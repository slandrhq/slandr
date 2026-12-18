import { scrubLogLine } from './logScrub.js'

/**
 * A support report's shape (0.10.0, K9): what both of its forms write, `deploy/slandr report` on the machine and Health →
 * Save a support report in the app, so the two read the same and are cleaned the same. Its sections in one order, each
 * a list of lines, rendered as plain text with `## ` headings and every section's lines in a code block, so it pastes
 * into a forum, an issue or a chat as written. The report is English wherever it's made (K9-D9, like Copy for a bug
 * report): whoever helps reads it, not the person who saved it.
 *
 * What it shows of the settings is decided by name, never by what a value looks like: a setting's value is shown only
 * when its name is on REPORT_ENV_VALUES, and every other setting is its name and set or unset. A setting nobody has
 * heard of is a name only, with no list to keep up. Each line is cleaned once more here with the shared rules
 * (scrubLogLine, addresses kept: doctor's DNS lines name the machine's own public address, which DNS publishes anyway);
 * the forms clean their log lines before this with the server's cleanLine, which also takes out the values it knows.
 */

/** The sections in the order a report has them, and their titles. */
export const REPORT_SECTIONS = [
  { id: 'slandr', title: 'Slandr and the install' },
  { id: 'machine', title: 'The machine' },
  { id: 'doctor', title: "Doctor's checks" },
  { id: 'voice', title: 'Voice, checked from the machine' },
  { id: 'health', title: 'Health, as the server sees it' },
  { id: 'voice-browser', title: 'The last voice check from a browser or phone' },
  { id: 'settings', title: 'Settings' },
  { id: 'errors', title: 'Errors in the last 24 hours' },
  { id: 'app', title: 'The app this was saved from' },
  { id: 'missing', title: 'Not in this report' },
] as const

export type ReportSectionId = (typeof REPORT_SECTIONS)[number]['id']

export interface ReportSection {
  id: ReportSectionId
  lines: string[]
}

/** The longest a line is in a report (the server's cleanLine cuts at the same). */
export const REPORT_LINE_MAX = 1000

/**
 * The settings whose values a report shows, by name: the five that say where and how it runs (0.10.0 K9's board).
 * Nothing else is ever shown by value. A name that sounds like a secret or an address (SECRET, PASSWORD, TOKEN, KEY,
 * CREDENTIAL, a name ending URL) can't be added: a test refuses it, PUBLIC_URL excepted, which is shown as its host
 * name only. SLANDR_INSTALL shows only as one of INSTALL_KINDS, COMPOSE_PROFILES only when every profile is the guide's.
 */
export const REPORT_ENV_VALUES = ['STORAGE_DRIVER', 'PUBLIC_URL', 'DOMAIN', 'SLANDR_INSTALL', 'COMPOSE_PROFILES'] as const

const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
// Slandr's settings are all named this way; a "name" that isn't (a line of a key in base64 split at its padding, say)
// is never shown, only counted
const SETTING_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

/** What a report shows for an allowlisted setting that is set: its host name for PUBLIC_URL, otherwise the value if it has the expected form. */
function shownValue(name: (typeof REPORT_ENV_VALUES)[number], value: string) {
  if (name === 'PUBLIC_URL') {
    try {
      const host = new URL(value).hostname
      return HOST_NAME.test(host) ? host : 'set (its host name is not a name)'
    } catch {
      return 'set (not an address)'
    }
  }
  if (name === 'DOMAIN') return HOST_NAME.test(value) ? value : 'set (not a host name)'
  if (name === 'SLANDR_INSTALL') return Object.prototype.hasOwnProperty.call(INSTALL_KINDS, value) ? value : 'set (not a known kind)'
  if (name === 'COMPOSE_PROFILES') {
    const profiles = value.split(',').map((p) => p.trim()).filter(Boolean)
    return profiles.length && profiles.every((p) => p in PROFILE_WORDS) ? profiles.join(',') : 'set (with a profile not in the guide)'
  }
  return /^[a-z0-9]{1,16}$/.test(value) ? value : 'set (not a known value)'
}

/**
 * A settings file's names, as a report lists them: `NAME  set` or `NAME  unset` (empty is unset, as Compose has it), in
 * the order they first appear, the last value of a name repeated being the one that counts; a value only for a name on
 * REPORT_ENV_VALUES. Lines whose name isn't a setting's name are left out and counted.
 */
export function envNames(entries: Iterable<readonly [string, string | null | undefined]>): string[] {
  // A Map keeps the order names first appear in; setting a name again changes its value, not its place
  const values = new Map<string, string>()
  let others = 0
  for (const [rawName, value] of entries) {
    const name = rawName.trim()
    if (!SETTING_NAME.test(name)) { others++; continue }
    values.set(name, (value ?? '').trim())
  }
  const order = [...values.keys()]
  const width = Math.max(0, ...order.map((n) => n.length)) + 2
  const lines = order.map((name) => {
    const value = values.get(name) as string
    const allowed = (REPORT_ENV_VALUES as readonly string[]).includes(name)
    const shown = !value ? 'unset' : allowed ? shownValue(name as (typeof REPORT_ENV_VALUES)[number], value) : 'set'
    return name.padEnd(width) + shown
  })
  if (others) lines.push(`(${others} ${others === 1 ? 'line' : 'lines'} not named as a setting, left out)`)
  return lines
}

const PROFILE_WORDS: Record<string, string> = {
  caddy: 'Caddy',
  tunnel: 'the tunnel',
  voice: 'voice',
  'claude-bot': 'the Claude bot',
  video: 'video',
}

/**
 * The words a report derives from settings it never shows by value (K9-D3): whether voice is on and where, whether
 * TURN on 443 is, and which of the guide's profiles run. `get` reads a setting (deploy/.env's on the machine, the
 * server's environment in the app).
 */
export function derivedSettings(get: (name: string) => string | null | undefined): string[] {
  const has = (name: string) => !!(get(name) ?? '').trim()
  const profiles = (get('COMPOSE_PROFILES') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  const known = [...new Set(profiles.filter((p) => p in PROFILE_WORDS))].map((p) => PROFILE_WORDS[p])
  const others = new Set(profiles.filter((p) => !(p in PROFILE_WORDS))).size
  const voice = profiles.includes('voice') ? 'on, beside Slandr' : has('LIVEKIT_URL') ? 'on, elsewhere' : 'off'
  // TURN on 443 is on exactly when it has a name (compose.yml); TURN=true without one is a half-made change
  const turn = has('TURN_DOMAIN')
    ? profiles.includes('caddy') && profiles.includes('voice') ? 'on' : 'on in the settings, but it needs Caddy and voice here'
    : (get('TURN') ?? '').trim() === 'true' ? 'off (TURN=true, but TURN_DOMAIN is empty)' : 'off'
  const runs = get('COMPOSE_PROFILES') === undefined || get('COMPOSE_PROFILES') === null
    ? 'no profiles set'
    : [known.join(', '), others ? `${known.length ? 'and ' : ''}${others} other ${others === 1 ? 'profile' : 'profiles'}` : ''].filter(Boolean).join(' ') || "none of the guide's profiles"
  return [`Voice: ${voice}`, `TURN on 443: ${turn}`, `Running beside Slandr: ${runs}`]
}

/**
 * The mail server's line (it's set in the app and kept in the database, not in deploy/.env): its host, port and
 * encryption shown, the user name and password as set or unset only (a user name is often an email address).
 */
export function mailWords(mail: { host?: string | null; port?: number | null; encryption?: string | null; username?: string | null; password?: string | null }) {
  const host = (mail.host ?? '').trim()
  if (!host) return 'Mail server: not set'
  const port = Number.isInteger(mail.port) && (mail.port as number) > 0 && (mail.port as number) < 65536 ? `port ${mail.port}` : 'no port'
  const encryption = ['starttls', 'tls', 'none'].includes(mail.encryption ?? '') ? (mail.encryption === 'none' ? 'no encryption' : (mail.encryption as string).toUpperCase()) : 'encryption not set'
  return `Mail server: ${HOST_NAME.test(host) ? host : 'set (not a host name)'}, ${port}, ${encryption}; user name ${mail.username ? 'set' : 'unset'}, password ${mail.password ? 'set' : 'unset'}`
}

/**
 * The machine's memory as people know its size, from /proc/meminfo's MemTotal (in kB): a 4 GB droplet shows about
 * 3.8 GB there, which is "about 4 GB" (it once read as 3 GB on a 4 GB droplet), with what was seen beside it.
 */
export function memoryWords(memTotalKb: number) {
  if (!Number.isFinite(memTotalKb) || memTotalKb <= 0) return 'not known'
  const mb = Math.round(Math.min(memTotalKb, 2 ** 40) / 1024)
  if (mb < 900) return `${mb} MB`
  return `about ${Math.max(1, Math.round(mb / 1024))} GB (${mb.toLocaleString('en-US')} MB seen)`
}

/** How Slandr was installed, in words (K9-D4): inferred on the machine, or SLANDR_INSTALL in a platform's template. */
export const INSTALL_KINDS = {
  compose: 'Docker Compose from deploy/',
  digitalocean: "DigitalOcean's one-click image",
  pi: 'A Raspberry Pi, from deploy/',
  tunnel: 'From deploy/, behind a Cloudflare tunnel',
  dokploy: 'Dokploy',
  coolify: 'Coolify',
  umbrel: 'Umbrel',
  casaos: 'CasaOS',
  platform: 'A one-click platform',
} as const

export type InstallKind = keyof typeof INSTALL_KINDS

export function installWords(kind: string | null | undefined) {
  return kind && Object.prototype.hasOwnProperty.call(INSTALL_KINDS, kind) ? INSTALL_KINDS[kind as InstallKind] : 'not known'
}

/** One line of a report: no line breaks or control characters, trailing space trimmed, cleaned, cut. */
function reportLine(line: string) {
  return scrubLogLine(line, { addresses: false }).replace(/\s+$/, '').slice(0, REPORT_LINE_MAX)
}

/**
 * The report as text: a title, when it was made and by which form, the reminder, then each section given in
 * REPORT_SECTIONS's order (one given twice has its lines joined; one not given is left out; one given with no lines
 * says so). A section's lines sit in a fenced block longer than any run of backticks in them, so nothing in a log line
 * can end the block or be read as a heading.
 */
export function renderReport(sections: ReportSection[], { madeAt, form }: { madeAt: Date; form: 'machine' | 'app' }) {
  const byId = new Map<ReportSectionId, string[]>()
  for (const s of sections) {
    const lines = s.lines.flatMap((l) => String(l).split(/\r\n|\r|\n/)).map(reportLine)
    byId.set(s.id, [...(byId.get(s.id) ?? []), ...lines])
  }
  const when = Number.isFinite(madeAt.getTime()) ? `${madeAt.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'at a time not known'
  const out = [
    '# Slandr support report',
    '',
    `Made ${when}, ${form === 'machine' ? 'on the machine (deploy/slandr report)' : 'in the app (Health, Save a support report)'}.`,
    "Read it before you share it. Secrets were taken out by their names, their values and their shapes; one in a shape nobody listed could still be here. Nothing has been sent anywhere.",
  ]
  for (const { id, title } of REPORT_SECTIONS) {
    const lines = byId.get(id)
    if (!lines) continue
    const body = lines.length ? lines : ['(nothing)']
    const longest = Math.max(0, ...body.map((l) => Math.max(0, ...(l.match(/`+/g) ?? []).map((run) => run.length))))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    out.push('', `## ${title}`, '', fence, ...body, fence)
  }
  return out.join('\n') + '\n'
}
