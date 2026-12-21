import { scrubLogLine } from '@slandr/shared'

/**
 * Secrets out of log lines (0.9.18), for what Instance admin shows of a log: the host helper's answers (it cleans them
 * itself first, deploy/helper.sh, with every value in deploy/.env), and, with Health's Recent errors, the server's own.
 * Taken out: the values of this process's secret settings (anything named a secret, password, token or key, and the
 * database's and Redis's addresses, which carry passwords) wherever they show; tokens (Bearer and Basic, JWTs, Better
 * Auth's cookies, token=, password= and the like, query strings whole, a webhook's token, the codes in reset, invite,
 * friend and verification links, a password inside an address, the values in Postgres's "Key (…)=(…)", what a failed
 * query was given); email
 * addresses; control characters; and, unless asked not to, addresses (IPv4 to its /24, IPv6 to its /48, until 0.10.0's
 * Data item settles on less).
 */

const SECRET_NAME = /SECRET|PASSWORD|PASSWD|TOKEN|_KEY$|^DATABASE_URL$|^REDIS_URL$|CREDENTIAL/
// Secrets kept in the database (0.10.0, K1d): the mail server's password, sign-in providers' client secrets, Klipy's key,
// Twitch's secret, the push key, the sign-up check's provider secret (k4d), outgoing webhooks' signing secrets, a Discord import's bot token. Never in the
// environment, so until now a line that carried one (a failed request's error, a container's log the helper read) showed
// it unless a pattern happened to catch it. Each is registered when this process first has it in clear
// (lib/secrets.ts: every value sealed or opened) and at start (lib/storedSecrets.ts); kept for the process's life, in
// memory only, and read by nothing but cleanLine. At most KNOWN_MAX, the newest kept: an instance with that many
// webhooks has its others caught when they're next opened.
const KNOWN_MAX = 5_000
const known = new Set<string>()

/**
 * The forms a secret takes in a line (fix round 1): as it is; inside a JSON string (a quote, a backslash or a control
 * character escaped: a container's log, a serialized error); the same with every non-ASCII character as \\u…;
 * URL-encoded (a secret in an address); form-encoded (a space as +, as a posted form or URLSearchParams has it; fix
 * round 2); and each URL form with its percent escapes in lower case as well (fix round 2). Each of 8 characters or
 * more. Out of scope: base64, and HTTP Basic's user:password in base64 (a secret's base64 depends on what's encoded
 * before it, the user name for Basic), so a secret in either is not taken out.
 */
function formsOf(value: string) {
  const json = JSON.stringify(value).slice(1, -1)
  const ascii = json.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const url = encodeURIComponent(value)
  const form = new URLSearchParams([['', value]]).toString().slice(1)
  const lower = (f: string) => f.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
  return [...new Set([value, json, ascii, url, lower(url), form, lower(form)])].filter((f) => f.length >= 8)
}

/** A value to take out of every line cleaned from now on (8 characters or more; shorter would cut ordinary words). */
export function knownSecret(value: string | null | undefined) {
  if (typeof value !== 'string' || value.length < 8 || known.has(value)) return
  if (known.size >= KNOWN_MAX) {
    const oldest = known.values().next().value as string
    known.delete(oldest)
    for (const form of formsOf(oldest)) forget(form)
  }
  known.add(value)
  for (const form of formsOf(value)) keep(stored, form)
}

/**
 * The passwords inside the database's and Redis's addresses, on their own (0.10.0, S57): deploy/compose.yml no longer
 * gives the server POSTGRES_PASSWORD (blanked: it's only in DATABASE_URL), so the password alone in a line is taken out
 * from here, as it was from that setting.
 */
function addressPasswords() {
  return ['DATABASE_URL', 'REDIS_URL'].flatMap((name) => {
    try {
      const password = decodeURIComponent(new URL(process.env[name] ?? '').password)
      return password.length >= 8 ? [password] : []
    } catch {
      return []
    }
  })
}

/**
 * The secrets looked for, every form of each, by its first 8 characters (1.0.1). A text is read once, each place in it
 * looked up here, however many there are: looking for each secret in turn through the whole text took longer with every
 * outgoing webhook on the instance (a page of Recent errors: seconds, at the 5,000 kept), on the server's one thread.
 */
type Forms = Map<string, string[]>
const START = 8
const stored: Forms = new Map()
function keep(forms: Forms, form: string) {
  const start = form.slice(0, START)
  const list = forms.get(start)
  if (list) list.push(form)
  else forms.set(start, [form])
}
// (one of it: another secret's form may be the same)
function forget(form: string) {
  const start = form.slice(0, START)
  const list = stored.get(start) ?? []
  const at = list.indexOf(form)
  if (at >= 0) list.splice(at, 1)
  if (!list.length) stored.delete(start)
}

/** This process's secret settings' values, read the first time they're needed */
let settings: Forms | null = null
function settingSecrets() {
  if (settings) return settings
  settings = new Map()
  const values = [
    ...Object.entries(process.env).filter(([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && v.length >= 8).map(([, v]) => v as string),
    // The earlier root secrets (0.10.0, S97), each on its own too: a line may carry one without the others
    ...(process.env.BETTER_AUTH_PREVIOUS_SECRETS ?? '').split(',').map((v) => v.trim()).filter((v) => v.length >= 8),
    ...addressPasswords(),
  ]
  for (const form of new Set(values.flatMap(formsOf))) keep(settings, form)
  return settings
}

/** The first `most` characters of `text` with every secret known taken out, one that begins in them whole */
function withoutSecrets(text: string, most: number) {
  const own = settingSecrets()
  let out = ''
  let from = 0 // what's before it is in `out`, or was a secret
  for (let i = 0; i < most && i <= text.length - START; i++) {
    const start = text.slice(i, i + START)
    let length = 0
    for (const forms of [own, stored]) for (const form of forms.get(start) ?? []) if (form.length > length && text.startsWith(form, i)) length = form.length
    if (!length) continue
    // (one that begins inside another: both go, under one mark)
    if (i >= from) out += `${text.slice(from, i)}‹secret›`
    from = Math.max(from, i + length)
  }
  return out + text.slice(from, Math.max(from, most))
}

/** How much of one text is cleaned: no pattern ever sees more (1.0.1). A line is cut at 1,000 after. */
export const TEXT_MOST = 10_000

/**
 * A text as the patterns are given it (1.0.1): without the secrets this process knows, and no longer than `most`. A
 * longer one loses the word the cut fell in as well, which may be the start of something only its whole shape gives
 * away (a token, an address with a password).
 */
export function cutText(text: string, most = TEXT_MOST) {
  const out = withoutSecrets(text, most)
  if (text.length <= most) return out
  let end = out.length
  while (end > 0 && !/\s/.test(out[end - 1])) end--
  return `${out.slice(0, end)}…`
}

/** A text cleaned as a line is, not cut at a line's length (at TEXT_MOST). */
export function cleanText(text: string, { addresses = true }: { addresses?: boolean } = {}) {
  return scrubLogLine(cutText(text), { addresses })
}

/** One line, cleaned (and cut at 1,000 characters). `addresses: false` leaves addresses (the machine's own, in doctor's checks). */
export function cleanLine(line: string, { addresses = true }: { addresses?: boolean } = {}) {
  return cleanText(line, { addresses }).slice(0, 1000)
}
