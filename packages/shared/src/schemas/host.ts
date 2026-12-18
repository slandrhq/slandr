import { z } from 'zod'
import type { JobView } from './instance.js'
import { tk } from '../i18n/index.js'
import type { ReportSection } from '../supportReport.js'

/**
 * The host helper (0.9.18): what Instance admin asks of the machine that needs Docker, for the Creator alone. It's
 * deploy/helper.sh, started by systemd as the deploying user when the server leaves a signed request in its inbox; it
 * does only the operations below, checks every argument again itself, and keeps its own limits. Its jobs are the
 * `host` lane's (one at a time, read through /api/instance/jobs/:id). Where no helper can be installed (a one-click
 * platform) the platform restarts and updates Slandr; the server still restarts itself without one.
 */

/**
 * What the helper does here: say it's there, doctor's checks, a service's log, a restart; and (0.9.18, later) find the
 * newest release in the repository this copy came from (`check-release`), and update to it (`update`); and move from
 * the one-click image's temporary address to a domain of the Creator's (`set-domain`); and (0.10.0, K9) the machine's
 * part of a support report (`report`: deploy/slandr report --machine --format kv).
 */
export const HostOps = ['ping', 'doctor', 'logs', 'restart', 'check-release', 'update', 'set-domain', 'report'] as const
export type HostOp = (typeof HostOps)[number]

/** The services whose logs the helper reads: only these, as a program run beside them may log what people asked it. */
export const HostLogServices = ['server', 'web', 'backup', 'postgres', 'redis', 'livekit', 'caddy', 'cloudflared'] as const
/** The services it restarts: never the server, which restarts itself (every node, through Redis) and never reaches it. */
export const HostRestartServices = ['web', 'backup', 'postgres', 'redis', 'livekit', 'meter', 'caddy', 'cloudflared', 'claude-bot'] as const
/** At most this many lines of a log; 200 unless asked. */
export const HOST_LOG_LINES_MAX = 500

/** POST /api/instance/host/logs: a service's last errors and warnings, secrets, emails and addresses taken out. */
export const HostLogsSchema = z.object({
  service: z.enum(HostLogServices),
  lines: z.number().int().min(1).max(HOST_LOG_LINES_MAX).default(200),
})
export type HostLogsInput = z.infer<typeof HostLogsSchema>

/**
 * POST /api/instance/host/restart (the password again, and an email to the Creators): one service; `server`, which
 * the server does itself; or `all`, every running service the helper restarts, then the server.
 */
export const HostRestartSchema = z.object({
  service: z.enum([...HostRestartServices, 'server', 'all']),
})
export type HostRestartInput = z.infer<typeof HostRestartSchema>

/** A release's version, as Update now names it: three numbers, no v, no leading zeros (never a branch or a ref). */
export const RELEASE_VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,5})$/

/**
 * POST /api/instance/host/update (the password again, an email to the Creators): the version to update to, which must
 * be the newest release this instance knows of; the helper checks it again against the newest release tag it fetches.
 */
export const HostUpdateSchema = z.object({
  version: z.string().regex(RELEASE_VERSION, tk('Name a release, like 0.9.19.')),
})
export type HostUpdateInput = z.infer<typeof HostUpdateSchema>

/**
 * An update's steps, in order (deploy/update.sh): a backup first, fetching, switching to the new release, its images,
 * restarting, checking it answers; and going back, when the new version wouldn't start before changing the database.
 */
export const HostUpdateSteps = ['backup', 'fetch', 'checkout', 'images', 'restart', 'check'] as const
export type HostUpdateStep = (typeof HostUpdateSteps)[number] | 'prepare' | 'rollback'

/**
 * How an update ended (its job's result): `updated`; `unchanged` (it stopped before anything was swapped: the backup,
 * fetching, the checkout); `rolled-back` (the new version wouldn't start and hadn't changed the database, so it went
 * back by itself); `stuck` (the new version changed the database and still didn't start, or going back failed: the
 * commands for going back are in `goBack`); `unknown` (it was cut off partway, the machine restarted or the helper
 * went quiet, so whether it changed anything isn't known: shown like `stuck`, with the commands for going back). The
 * job's progress, while it runs: `step`, `done` and `total`.
 */
export interface HostUpdateResult {
  outcome: 'updated' | 'unchanged' | 'rolled-back' | 'stuck' | 'unknown'
  from: string | null
  to: string | null
  /** The step it stopped at (a failure), or the last one */
  step: HostUpdateStep | null
  /** How long it took, in seconds */
  seconds: number | null
  /** The backup made first (its folder's name in deploy/backups), when there was one */
  backup: string | null
  /** For `stuck` and `unknown`: where Slandr is on the machine (when known), and the release to check out before restoring the backup */
  goBack: { folder: string | null; tag: string } | null
  /** The end of the update's log, cleaned of secrets */
  lines: string[]
}

/** What the helper knows of the checkout, at its last ping. */
export interface HostMachine {
  /** The helper's version */
  helper: string
  /** The version checked out (package.json) */
  slandr: string
  /** The release tag checked out (v0.9.18), or null on a branch or a changed copy */
  tag: string | null
  /** Whether Slandr's code (deploy/ aside) is as the release has it */
  clean: boolean
  /** Where its images come from (SLANDR_REGISTRY) */
  registry: string | null
  /** How it was started: by systemd, or by hand (deploy/slandr helper run) */
  by: 'systemd' | 'hand'
}

/** One of deploy/slandr doctor's checks. */
export interface HostCheck {
  level: 'ok' | 'warn' | 'bad' | 'info'
  /** machine, containers, site, backups, voice */
  area: string
  text: string
}

/** deploy/slandr doctor's answer: whether anything is broken (bad), and each check. */
export interface HostDoctor {
  ok: boolean
  version: string | null
  checks: HostCheck[]
}

/** GET /api/instance/host */
export interface HostView {
  /**
   * `platform`: there's no helper to ask here (no deploy folder: a one-click platform restarts and updates Slandr);
   * `off`: turned off (HOST_HELPER=off); `not-installed`: deploy/slandr helper install hasn't been run (or was undone);
   * `installed`: it has answered at least once.
   */
  helper: 'platform' | 'off' | 'not-installed' | 'installed'
  /** When it last answered anything, and its version then */
  answeredAt: string | null
  version: string | null
  machine: HostMachine | null
  doctor: (HostDoctor & { at: string }) | null
  /** The host lane's job running or waiting now, if any */
  job: JobView | null
}

// ---------------------------------------------------------------- Instance admin → Health (0.9.18)

/** The services Health shows, in its order: what the server reaches from inside, and the backup service by its reports. */
export const HostServiceIds = ['server', 'web', 'postgres', 'redis', 'livekit', 'meter', 'caddy', 'cloudflared', 'backup'] as const
export type HostServiceId = (typeof HostServiceIds)[number]

/**
 * How a service is: `running` (it answers the server, and Docker says it's running: the helper's last check),
 * `answers` (it answers the server; whether its container is healthy needs the helper), `slow` (it answered, but
 * slowly), `unhealthy` (Docker: running, but failing its own health check), `oom` (Docker: stopped for using more
 * memory than its limit), `stopped` (Docker: not running), `no-answer` (the server can't reach it).
 */
/** How full Redis may be before Health warns (0.10.0, F7, S47): at 100 it refuses anything new */
export const REDIS_WARN_PERCENT = 80
/**
 * Redis is called full from here (fix round 3): it refuses a write once its memory passes its maxmemory, and between
 * refusals what runs out makes a little room, so a Redis that's refusing reads 99% as often as 100.
 */
export const REDIS_FULL_PERCENT = 99

export type HostServiceState = 'running' | 'answers' | 'slow' | 'unhealthy' | 'oom' | 'stopped' | 'no-answer'

/**
 * The sizes Health names for SERVER_MEMORY (0.10.2), smallest first, each as the setting is written (a whole number
 * with m or g: deploy/lib.sh's check). The server's limit is 768m unless set.
 */
export const SERVER_MEMORY_SIZES = ['1g', '1536m', '2g', '3g', '4g', '6g', '8g', '12g', '16g'] as const
export type ServerMemorySize = (typeof SERVER_MEMORY_SIZES)[number]
const sizeBytes = (size: ServerMemorySize) => Number.parseInt(size, 10) * (size.endsWith('g') ? 1024 ** 3 : 1024 ** 2)

/** The next size up from a limit in bytes: the first of SERVER_MEMORY_SIZES above it, or null from 16g on. */
export function nextServerMemory(limit: number): { size: ServerMemorySize; bytes: number } | null {
  if (!Number.isFinite(limit) || limit < 0) return null
  for (const size of SERVER_MEMORY_SIZES) {
    const bytes = sizeBytes(size)
    if (bytes > limit) return { size, bytes }
  }
  return null
}

/**
 * How the server's memory limit is raised where it runs (0.10.2): `deploy` (SERVER_MEMORY in deploy/.env, then
 * deploy/update.sh --no-pull), `platform` (SERVER_MEMORY in the platform's environment for the app: Coolify, Dokploy,
 * whatever runs deploy/templates/compose.yml), `elsewhere` (CasaOS and umbrelOS, where it isn't a setting, and any
 * container whose limit somebody else set). `to` is the next size up, as the setting is written; none from 16g on.
 */
export interface ServerMemoryRaise {
  how: 'deploy' | 'platform' | 'elsewhere'
  to?: ServerMemorySize
}

export interface HostService {
  id: HostServiceId
  state: HostServiceState
  /** How long it took to answer the server, in milliseconds (null when it wasn't asked, or didn't answer) */
  ms: number | null
  /** What doctor's last check said of its container, word for word, and when (null without the helper) */
  docker: { text: string; at: string } | null
  /** Whether Restart is offered: the server always (it restarts itself); the others through the helper */
  restart: boolean
  /** Whether Recent errors can read its log: the server's own always; the others through the helper */
  logs: boolean
  /** The server: seconds since it started */
  upSeconds?: number
  /** Postgres: the database's size; Redis: the memory it uses */
  bytes?: number | null
  /** Redis: the most memory it may use (its maxmemory; null when it has none), past which it refuses writes (0.10.0, F7) */
  maxBytes?: number | null
  /** LiveKit: calls going on now, and the people in them (Slandr's rooms) */
  calls?: number | null
  people?: number | null
  /**
   * LiveKit: the video meter (0.10.0, K11): off, quiet (on but not asking: not running), or running, with Slandr's own
   * LiveKit (it watches every call at no cost to anyone's upload), another (it watches calls of two or more, and a
   * camera there sends its top layer), or not known yet (no call since it started)
   */
  meter?: 'off' | 'quiet' | 'slandr' | 'stock' | 'unknown'
  /** cloudflared: connections to Cloudflare */
  connections?: number | null
  /** The backup service: the last backup finished, and the next nightly one (null when the schedule is off) */
  lastAt?: string | null
  nextAt?: string | null
}

/**
 * Something on Health that needs the Creator, which Home's Instance health card shows too: a service down or failing,
 * the certificate running out, memory nearly gone, the helper gone quiet, or one of doctor's ✗ checks about anything
 * else. The disk and the backups have rows of their own.
 */
export type HostProblem =
  | { kind: 'service'; service: HostServiceId; state: 'slow' | 'unhealthy' | 'oom' | 'stopped' | 'no-answer'; at: string | null }
  // The certificate: ending within 14 days or ended (daysLeft), one browsers won't trust (untrusted: why, in Node's
  // word: self-signed, an issuer they don't know such as Let's Encrypt's staging, a broken chain, another name), or none
  // handed out at all (missing: Caddy answers but has no certificate for the domain yet). Caddy's, or whatever is in front
  | { kind: 'certificate'; by: 'caddy' | 'outside'; domain: string; daysLeft: number | null; untrusted: string | null; missing: boolean }
  // Redis at REDIS_WARN_PERCENT of its maxmemory or more (0.10.0, F7, S47): at 100 it refuses writes.
  // The server's (0.10.2) also says what would help: its limit, and either how the limit is raised here with the next
  // size up (`raise`), or the machine's own memory when the machine is too short for a higher limit to help (`machine`).
  // A server before 0.10.2 sends neither, and a `how` newer than the app reads as `elsewhere`
  | { kind: 'memory'; of: 'machine' | 'server' | 'redis'; percent: number; limit?: number; raise?: ServerMemoryRaise; machine?: { total: number; available: number } }
  // Slandr's own database role at the scripts' last start (0.10.0, S92; deploy/lib.sh, ensure_db_app_role): it couldn't
  // be checked, so the server connects as it with the password it had (failed), or it was never made, so the server
  // connects as Postgres's superuser (superuser)
  | { kind: 'database-role'; step: 'failed' | 'superuser' }
  | { kind: 'helper'; answeredAt: string | null }
  | { kind: 'check'; text: string }
  // Values still sealed or signed under an earlier root secret (0.10.0, S97: BETTER_AUTH_PREVIOUS_SECRETS), which the
  // server's start writes again under the current one: more than 0 only when that failed for some
  | { kind: 'earlier-secret'; count: number }
  // The video service (0.10.0, S104: deploy/compose.yml's video, where ffmpeg runs as its own user with no network) not
  // answering the server: videos are refused until it does
  | { kind: 'video-service' }
  // The video meter (0.10.0, K11) silent while a call it should watch goes on: what calls' video really sends isn't checked
  | { kind: 'video-meter' }

/** The site's certificate: Caddy's here (read from caddy:443), the address's as the public sees it, or Cloudflare's. */
export interface HostCertificate {
  by: 'caddy' | 'outside' | 'cloudflare'
  domain: string
  /** When it ends, and in how many days (null when it couldn't be read, or Cloudflare keeps it) */
  endsAt: string | null
  daysLeft: number | null
  /** Who issued it ("Let's Encrypt") */
  issuer: string | null
  /** Why it couldn't be read, in plain words */
  error: string | null
  /** Why browsers won't trust it, in Node's word (DEPTH_ZERO_SELF_SIGNED_CERT, ERR_TLS_CERT_ALTNAME_INVALID…); null when they do */
  untrusted: string | null
}

/** GET /api/instance/host/health: Instance admin → Health, the Creator's. */
export interface HostHealthView {
  /** Whether there's a helper to ask (HostView['helper']), when it last answered, and doctor's last run */
  helper: HostView['helper']
  answeredAt: string | null
  doctorAt: string | null
  /** The host lane's job now (a check, a restart), if any */
  job: JobView | null
  /** When the server looked (it looks again at most every 15 seconds) */
  checkedAt: string
  services: HostService[]
  certificate: HostCertificate | null
  /** Voice as the server reaches it: here (LiveKit beside Slandr) or elsewhere, where, and when LiveKit last told it of a call */
  voice: { where: 'here' | 'elsewhere'; address: string; state: 'answers' | 'slow' | 'no-answer'; ms: number | null; lastEventAt: string | null } | null
  /** The machine's memory (/proc/meminfo) and the server's own, against its container's limit (null outside one) */
  memory: { machine: { total: number; available: number } | null; server: { used: number; limit: number | null } }
  /** The fuller of the uploads' and the temporary folder's disks, and whether it's under Storage's warning */
  disk: { free: number; total: number; low: boolean } | null
  /** Errors in the last day: the server's own, and each service whose log was read in that day (when) */
  errors: { server: number; services: { service: HostServiceId; count: number; at: string }[] }
  /**
   * Videos waiting their turn (0.9.19, part twelve): how many wait and are being prepared, since when the oldest has
   * waited, the bytes their originals hold on the disk against the cap, and how many failed in the last day
   */
  videos: { waiting: number; preparing: number; oldestAt: string | null; bytes: number; capBytes: number; lanes: number; failedToday: number }
  problems: HostProblem[]
}

/** One line of Recent errors: when, how bad, what it said (cleaned), and how many times in a row it said it. */
export interface HostErrorLine {
  at: string | null
  level: 'fatal' | 'error' | 'warn'
  text: string
  count: number
}

/**
 * GET /api/instance/host/errors?service=: a service's errors and warnings in the last day, cleaned. The server's own
 * come from its error list in Redis; another service's from the last time the helper read its log (`readAt`), with
 * `job` while it reads it again (POST /api/instance/host/logs).
 */
export interface HostErrorsView {
  service: HostServiceId
  lines: HostErrorLine[]
  readAt: string | null
  job: JobView | null
}

/** POST /api/instance/host/voice-test-token: a throwaway room for the voice check from this browser. */
export interface VoiceTestToken {
  url: string
  token: string
  /** Whether TURN is set up here (TURN=true and TURN_DOMAIN in deploy/.env), so the check tries it */
  turn: boolean
  /** The UDP ports calls use here, in words ("7882, and 40000–49999"), for what to open; null when unknown */
  udp: string | null
}

// ---------------------------------------------------------------- a domain of your own (0.9.18)

/**
 * The one-click image's temporary address (deploy/templates/digitalocean): https://<its IPv4, dashed or dotted>.sslip.io,
 * which sslip.io answers with that address. Gives the IPv4 address, or null for any other name.
 */
export function temporaryAddressIp(host: string): string | null {
  const m = /^(\d{1,3})[.-](\d{1,3})[.-](\d{1,3})[.-](\d{1,3})\.sslip\.io$/.exec(host)
  return m ? m.slice(1, 5).join('.') : null
}

/** A domain's shape: labels of letters, digits and hyphens (no hyphen at either end), two or more, the last starting with a letter. */
export const PUBLIC_DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/

/** Names no domain can be moved to: wildcard-DNS services (shared by everyone) and names no public certificate is issued for. */
const NOT_PUBLIC = /(^|\.)(sslip\.io|nip\.io|localhost|local|test|example|invalid|internal|lan|home|arpa)$/

/**
 * A domain Instance admin may move the instance to (deploy/lib.sh's good_public_domain says the same): lowercase letters,
 * digits and hyphens in each label (1 to 63, no hyphen at either end), two labels or more, the last starting with a
 * letter (never an IP address), 100 characters at most, no trailing dot; not sslip.io or nip.io, not a special-use name.
 * `testSuffix` (DOMAIN_TEST_SUFFIX: a drill on a machine with no DNS of its own) allows the names under it. Returns
 * why not, in plain words (a phrase for the catalog: `t(problem)` where it's shown), or null.
 */
export function domainProblem(domain: string, testSuffix?: string | null): string | null {
  if (!domain) return tk('Enter a domain, like chat.example.com.')
  if (domain.length > 100) return tk('That’s longer than a domain can be here (100 characters).')
  if (domain.endsWith('.')) return tk('Leave off the dot at the end.')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(domain) || domain.includes(':')) return tk('That’s an IP address. Enter a domain that points at it.')
  if (!PUBLIC_DOMAIN.test(domain)) {
    return /[A-Z]/.test(domain) ? tk('Use lowercase letters.') : tk('That doesn’t look like a domain: letters, digits and hyphens, with dots between the parts, like chat.example.com.')
  }
  if (testSuffix && domain.endsWith(`.${testSuffix}`)) return null
  if (NOT_PUBLIC.test(domain)) return /sslip\.io$|nip\.io$/.test(domain) ? tk('That’s a temporary address like this one. Enter a domain of your own.') : tk('No certificate is issued for a name like that. Enter a public domain.')
  return null
}

/** POST /api/instance/host/domain and /domain/check: the domain, lowercased and trimmed (the server checks it again). */
export const HostDomainSchema = z.object({
  domain: z.string().max(200).transform((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')),
})
export type HostDomainInput = z.infer<typeof HostDomainSchema>

/** What doesn't come along to a new address, said wherever a move is (its dialog, its end on the page, the email): phrases for the catalog, translated there. */
export const DOMAIN_AFTER: readonly string[] = [
  tk('Passkeys made at the old address don’t work at the new one: add them again in Settings → Security after signing in.'),
  tk('Notifications on phones and in browsers need turning on again at the new address.'),
  tk('The desktop app needs the new address added as an instance.'),
]

/** The commands that put a move's settings before back, on the machine, when it ended stuck or cut off. */
export const domainGoBack = (backup: string | null | undefined) =>
  backup ? `cp deploy/helper/state/${backup} deploy/.env && deploy/update.sh --no-pull` : null

/** set-domain's steps, in order: its DNS checked, the settings written, Slandr restarted, the new address answering over HTTPS. */
export const HostDomainSteps = ['dns', 'settings', 'restart', 'https'] as const
export type HostDomainStep = (typeof HostDomainSteps)[number] | 'rollback'

/** What a name's DNS says, against this machine: its addresses, and whether they all point here. */
export interface HostDnsAnswer {
  name: string
  /** Its A (IPv4) records */
  found: string[]
  /** Its AAAA (IPv6) records: each must be this machine's own, which the helper checks on the machine */
  aaaa: string[]
  /** Every A record is this machine's address */
  ok: boolean
}

/** POST /api/instance/host/domain/check */
export interface HostDomainCheck {
  domain: string
  /** This machine's address, which the records must point at */
  ip: string
  /** The domain, and turn.<domain> when calls go through port 443 (TURN) */
  names: HostDnsAnswer[]
  ok: boolean
}

/** How a change ended (its job's result): `changed`, `rolled-back` (back on the temporary address by itself), or `stuck`. */
export interface HostDomainResult {
  /** unknown: cut off partway (the machine restarted, the helper stopped answering), so which address it's on isn't known */
  outcome: 'changed' | 'rolled-back' | 'stuck' | 'unknown' | 'unchanged'
  from: string | null
  to: string | null
  /** Moved, but something after it didn't go as it should (the old address not forwarding yet), in words */
  warning?: string | null
  /** stuck or unknown: the copy of the settings before, under deploy/helper/state/ (domain-<id>.env), when there is one */
  backup?: string | null
  /** When it was refused for its DNS: the name, what it found, and this machine's address */
  dns?: { name: string; found: string[]; want: string } | null
  lines?: string[]
}

/**
 * GET /api/instance/host/domain (the Creator's): whether the instance is still on the one-click image's temporary
 * address, the address and this machine's IP, whether TURN needs turn.<domain> too, whether the helper here can make the
 * change, what Confirm it's you will ask for, and the change going on now (or the last one, for a day).
 */
export interface HostDomainView {
  temporary: boolean
  address: string | null
  ip: string | null
  turn: boolean
  helper: HostView['helper']
  /** The helper here knows set-domain (an older one doesn't) */
  canChange: boolean
  /** DOMAIN_TEST_SUFFIX: names under it are allowed (a drill on a machine with no DNS of its own); null on any real instance */
  testSuffix: string | null
  confirm: { hasPassword: boolean; twoFactor: boolean } | null
  job: JobView | null
}

/**
 * A voice check's outcome, from Health's Voice from this browser (0.10.0, K9), kept 30 days for a support report:
 * passed (UDP straight through); UDP blocked, so calls fell back to TCP; TURN only (UDP blocked, TURN carried it);
 * nothing came back at all; LiveKit not reached.
 */
export const VoiceCheckOutcomes = ['passed', 'udp-blocked', 'turn-only', 'nothing-back', 'unreachable'] as const
export type VoiceCheckOutcome = (typeof VoiceCheckOutcomes)[number]
/** PUT /api/instance/host/voice-check: the outcome alone (where it ran from is read from the request). */
export const VoiceCheckSchema = z.object({ outcome: z.enum(VoiceCheckOutcomes) }).strict()

/**
 * Why a support report has the machine's part or not (0.10.0, K9): `included` (the helper's report), `not-asked`
 * (the Creator saved the server's part alone), or what the helper is: `platform` (none on a one-click platform), `off`,
 * `not-installed`, `older` (installed, without the report operation).
 */
export type HostReportMachine = 'included' | 'not-asked' | 'platform' | 'off' | 'not-installed' | 'older'
/** POST /api/instance/host/report's answer, and GET /api/instance/host/report/:id's: the report's sections, cleaned. */
export interface HostReportView {
  sections: ReportSection[]
  machine: HostReportMachine
  /** The instance's address's host name, for the file's name */
  host: string
}
/** POST /api/instance/host/report: with the machine's part (when there's a helper to ask), or the server's alone. */
export const HostReportSchema = z.object({ machine: z.boolean().default(true) }).strict()
