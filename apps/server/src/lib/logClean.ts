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
let secretValues: string[] | null = null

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
  if (known.size >= KNOWN_MAX) known.delete(known.values().next().value as string)
  known.add(value)
  secretValues = null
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

/** This process's secret settings' values and the stored ones it knows, longest first (so one inside another doesn't leave the rest showing). */
function secrets() {
  if (!secretValues) {
    secretValues = [...new Set([
      ...Object.entries(process.env).filter(([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && v.length >= 8).flatMap(([, v]) => formsOf(v as string)),
      // The earlier root secrets (0.10.0, S97), each on its own too: a line may carry one without the others
      ...(process.env.BETTER_AUTH_PREVIOUS_SECRETS ?? '').split(',').map((v) => v.trim()).filter((v) => v.length >= 8).flatMap(formsOf),
      ...addressPasswords().flatMap(formsOf),
      ...[...known].flatMap(formsOf),
    ])].sort((a, b) => b.length - a.length)
  }
  return secretValues
}

/**
 * A text cleaned as a line is, not cut: an error's stack in the server's own log (0.10.0, F7, S99: lib/errorLog.ts's
 * errForLog). What a failed query was given is taken out before it comes here, up to the stack's first frame; here
 * "params: " would take everything after it.
 */
export function cleanText(text: string, { addresses = true }: { addresses?: boolean } = {}) {
  let out = text
  for (const s of secrets()) out = out.split(s).join('‹secret›')
  return scrubLogLine(out, { addresses })
}

/** One line, cleaned (and cut at 1,000 characters). `addresses: false` leaves addresses (the machine's own, in doctor's checks). */
export function cleanLine(line: string, { addresses = true }: { addresses?: boolean } = {}) {
  return cleanText(line, { addresses }).slice(0, 1000)
}
