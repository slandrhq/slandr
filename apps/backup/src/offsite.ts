import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, createPublicKey, randomInt, type KeyObject } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { judgeHost, judgeResolved, OffsiteSchema, parseBucketAddress, parseIP, providerName, type OffsiteFailure, type OffsiteInput } from '@slandr/shared'
import { config } from './config.js'
import { db, notify, report, stopAsked, type Job } from './db.js'
import { size } from './folders.js'
import { jobSigned, linkKey, newKeyPair, open, privateFromPem, rawPublic, seal, signJob, signPublic } from './seal.js'

/**
 * Copies off the machine (0.9.18): after each backup, a copy with restic (encrypted before it leaves, only what changed
 * sent) to an S3-compatible bucket or to another server over SFTP, kept for a number of days. Everything secret stays
 * here, in /state (the backup_state volume, mode 700, each file 600), never in Postgres:
 *
 *   seal.key          this service's X25519 key: the server seals a bucket's secret key to its public half
 *   ssh/id_ed25519    its SSH key, for authorized_keys on the server copies go to
 *   ssh/known_hosts   the server's host key, pinned as the Creator checked it
 *   offsite.json      where copies go, the bucket's keys, and the repository's password
 *   offsite-keys.json passwords made for a place not saved yet (a test that made the repository there, then failed),
 *                     so trying the same place again can open it
 *   restic-cache/     restic's cache
 *
 * Where a copy may go is judged as it connects, not only as it was saved (offsiteAddress.ts in @slandr/shared): restic
 * reaches a bucket only through a gate here, an HTTPS CONNECT proxy on 127.0.0.1 that lets it reach the bucket's own
 * host and port (or <bucket>.<host>, as the S3 client addresses some providers) and nothing else, resolving the name
 * itself and judging the address it got (so a name that resolves to 127.0.0.1 or 169.254.169.254 tomorrow is refused
 * tomorrow); SSH connects to the address judged a moment before, never to a name, with the host key pinned.
 *
 * Saving tests before anything is kept: a new setup is written beside the old one and takes its place only when the
 * test passed and the page is still waiting for it (the server marks the job every half second while it waits; a
 * server restarted mid-test, or one that gave up, leaves a setup nobody saw the key of, so it isn't saved). Every job
 * this service takes from the page is signed by the server with the link's key (seal.ts), and refused unsigned.
 */

export class OffsiteError extends Error {
  constructor(readonly reason: OffsiteFailure, message: string) { super(message) }
}

export interface OffsiteConfig {
  kind: 's3' | 'sftp'
  // A bucket: its address (https://host[:port]), name, folder, and keys
  endpoint?: string; bucket?: string; prefix?: string; keyId?: string; secret?: string
  // A server over SSH: where, who, which folder, and its host key as pinned (fingerprint and the key itself)
  host?: string; port?: number; user?: string; path?: string; hostKey?: string; hostKeyLine?: string
  keepDays: number
  onMyNetwork: boolean
  // The repository's password (the key the Creator was shown once), and what the last test found
  password: string
  noDelete: boolean
  prunedAt?: string
}

const state = () => config.stateDir
const files = {
  sealKey: () => path.join(state(), 'seal.key'),
  sshDir: () => path.join(state(), 'ssh'),
  sshKey: () => path.join(state(), 'ssh', 'id_ed25519'),
  knownHosts: () => path.join(state(), 'ssh', 'known_hosts'),
  offsite: () => path.join(state(), 'offsite.json'),
  // Every place's password this service has had (a place set up before, one a test made and then failed), so a copy
  // set up again where it went before, after Stop copying or another place, opens what's there
  keys: () => path.join(state(), 'offsite-keys.json'),
  cache: () => path.join(state(), 'restic-cache'),
}
// The pinned host key's name in known_hosts: SSH connects to an address, and looks the key up under this
const HOST_ALIAS = 'slandr-offsite'

const exists = (p: string) => lstat(p).then(() => true, () => false)

/** Write a secret: a file of its own beside it, mode 600, renamed into place. */
async function writeSecret(file: string, content: string) {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, content, { mode: 0o600 })
  await rename(tmp, file)
}

// ---------------------------------------------------------------- the service's own keys

/** What this container has: restic, and ssh with ssh-keygen and ssh-keyscan. Without restic there are no copies. */
export const tools = { restic: false, ssh: false }
let sealPrivate: KeyObject | null = null
/** Its public keys (null while it can't make copies) */
const own = { publicKey: null as string | null, sshKey: null as string | null }

/**
 * The link's key, from deploy/.env's BETTER_AUTH_SECRET (the server's own env_file), read each time (a secret changed
 * there is the new one at once); the container's environment's when there's no deploy/.env to read (a platform that
 * keeps settings elsewhere and passes them in). Null when it has neither: copies off the machine can't be set up then.
 */
export async function link(): Promise<Buffer | null> {
  const value = await envSetting('BETTER_AUTH_SECRET')
  return value ? linkKey(value) : null
}

/**
 * The link's keys a signature is checked with (0.10.0, S97): the current secret's, then, in the 15 minutes after a
 * rotation (BETTER_AUTH_ROTATED_AT, seconds; deploy/slandr rotate-secret writes it), each earlier one's still listed in
 * BETTER_AUTH_PREVIOUS_SECRETS (comma-separated), so a job the server signed just before the rotation, or the schedule
 * before its start signs it again, still counts; after that, only the current one's, so whoever holds a leaked secret
 * left listed can't sign a job with it. What this service signs is signed with the current one alone (link). Empty
 * when there's no current secret.
 */
export const SIGNATURE_GRACE_S = 15 * 60
export async function links(now = Date.now()): Promise<Buffer[]> {
  const current = await envSetting('BETTER_AUTH_SECRET')
  if (!current) return []
  const at = Number((await envSetting('BETTER_AUTH_ROTATED_AT'))?.trim() || NaN)
  const grace = Number.isInteger(at) && now / 1000 >= at - 60 && now / 1000 < at + SIGNATURE_GRACE_S
  const earlier = grace ? (await envSetting('BETTER_AUTH_PREVIOUS_SECRETS') ?? '').split(',').map((v) => v.trim()).filter((v) => v && v !== current) : []
  return [...new Set([current, ...earlier])].map(linkKey)
}

/**
 * A setting from deploy/.env, read each time; the container's environment's when there's no deploy/.env to read.
 * deploy/.env as deploy/lib.sh writes it: KEY=value lines, the value maybe in quotes. No `export`, inline comments or
 * $ interpolation are read; a secret written that way reads differently from the server's, and a mismatch fails
 * safe: the server's jobs are refused, never a stranger's taken.
 */
export async function envSetting(name: string): Promise<string | undefined> {
  const text = await readFile(config.envFile, 'utf8').catch(() => null)
  if (text === null) return process.env[name]
  const at = new RegExp(`^\\s*${name}\\s*=`)
  const line = text.split('\n').reverse().find((l) => at.test(l))
  return line ? line.replace(new RegExp(`^\\s*${name}\\s*=\\s*`), '').trim().replace(/^(['"])(.*)\1$/, '$2') : process.env[name]
}

/** What it publishes in backup_settings: its X25519 key signed with the link's key (with its SSH key), and the SSH key. */
export async function published() {
  const key = own.publicKey ? await link() : null
  return { publicKey: key && own.publicKey ? signPublic(key, own.publicKey, own.sshKey) : null, sshKey: key ? own.sshKey : null }
}

/** Whether a job came from the server: its signature with the link's key. */
export async function signedByServer(job: Job) {
  const keys = await links()
  return { key: keys.length > 0, ok: keys.some((key) => jobSigned(key, job.id, job.kind, job.payload)) }
}

/** Sign a job of its own (the nightly backup it queues), as the server signs the page's, with the same expiry. */
export async function signOwn(id: string, kind: string, payload: Record<string, unknown>) {
  const key = await link()
  if (!key) return payload
  const withExpiry = { ...payload, expires: await dbClock() + EXPIRY_MS }
  return { ...withExpiry, sig: signJob(key, id, kind, withExpiry) }
}

/** How long a signed job may wait to be run: the server signs it with an expiry ten minutes on. */
const EXPIRY_MS = 10 * 60_000
/** Now, by the database's clock (the server's expiries are written by it; the machines' clocks needn't agree). */
async function dbClock() {
  const { rows } = await db().query(`select (extract(epoch from now()) * 1000)::bigint::text as at`)
  return Number(rows[0].at)
}

/**
 * Whether a signed job may run now: not expired (by the database's clock), and not run before. Each id run is kept in
 * /state/jobs-run.json for as long as its job could still be unexpired, so a finished job put back in the queue (by
 * someone who can write to the database: a replayed new key would remove the Creator's) is refused, not run again.
 */
export async function mayRun(job: Job): Promise<'ok' | 'expired' | 'replayed'> {
  const now = await dbClock()
  const expires = job.payload.expires
  if (typeof expires !== 'number' || now > expires) return 'expired'
  const file = path.join(state(), 'jobs-run.json')
  let ran: Record<string, number> = {}
  try { ran = JSON.parse(await readFile(file, 'utf8')) as Record<string, number> } catch { /* none yet */ }
  if (ran[job.id] !== undefined) return 'replayed'
  for (const [id, at] of Object.entries(ran)) if (now - at > EXPIRY_MS * 2) delete ran[id]
  ran[job.id] = now
  await mkdir(state(), { recursive: true, mode: 0o700 }).catch(() => {})
  await writeSecret(file, JSON.stringify(ran)).catch((err: unknown) => console.error(`Couldn’t remember job ${job.id} as run: ${err instanceof Error ? err.message : String(err)}`))
  return 'ok'
}

export async function prepare() {
  tools.restic = !spawnSync(config.resticBin, ['version'], { stdio: 'ignore' }).error
  tools.ssh = ['ssh', 'ssh-keygen', 'ssh-keyscan'].every((t) => !spawnSync(t, ['-V'], { stdio: 'ignore' }).error)
  if (!tools.restic) {
    console.log('restic isn’t here, so copies off the machine can’t be made (the backup image has it).')
    return
  }
  await mkdir(state(), { recursive: true, mode: 0o700 })
  // Its own and nobody else's (a volume Docker made, or a folder someone mounted, may come readable by all)
  await chmod(state(), 0o700).catch(() => {})
  let pem = await readFile(files.sealKey(), 'utf8').catch(() => null)
  if (!pem) {
    const pair = newKeyPair()
    await writeSecret(files.sealKey(), pair.privatePem)
    pem = pair.privatePem
  }
  sealPrivate = privateFromPem(pem)
  own.publicKey = rawPublic(createPublicKey(sealPrivate)).toString('base64')
  if (!(await link())) console.log('deploy/.env has no BETTER_AUTH_SECRET this service can read, so copies off the machine can’t be set up (it checks the server’s word with it).')
  if (tools.ssh) {
    await mkdir(files.sshDir(), { recursive: true, mode: 0o700 })
    if (!(await exists(files.sshKey()))) {
      const made = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'slandr-backup', '-f', files.sshKey()], { encoding: 'utf8' })
      if (made.status !== 0) console.error(`Couldn’t make the SSH key: ${made.stderr.trim()}`)
    }
    own.sshKey = (await readFile(`${files.sshKey()}.pub`, 'utf8').catch(() => '')).trim() || null
  }
}

// ---------------------------------------------------------------- where copies go

export async function readOffsite(): Promise<OffsiteConfig | null> {
  const text = await readFile(files.offsite(), 'utf8').catch(() => null)
  if (!text) return null
  try {
    return JSON.parse(text) as OffsiteConfig
  } catch {
    return null
  }
}

const bracketed = (host: string) => (host.includes(':') ? `[${host}]` : host)

/** restic's name for the repository: s3:https://host/bucket/folder, or sftp:user@host:/folder */
export function location(c: OffsiteConfig) {
  if (c.kind === 's3') return `s3:${c.endpoint}/${c.bucket}${c.prefix ? `/${c.prefix}` : ''}`
  return `sftp:${c.user}@${bracketed(c.host!)}:${c.path}`
}
// The place itself, for the passwords kept per place (an SSH server's port is part of it)
const placeOf = (c: OffsiteConfig) => (c.kind === 'sftp' ? `${location(c)}#${c.port}` : location(c))

/** What the page says of it: "Backblaze B2 · kestrel-backups/slandr", "slandr@nas.home.arpa:/volume1/slandr-backups" */
export function labelOf(c: OffsiteConfig) {
  if (c.kind === 's3') {
    const parsed = parseBucketAddress(c.endpoint!)
    return `${parsed.ok ? providerName(parsed.host) : c.endpoint} · ${c.bucket}${c.prefix ? `/${c.prefix}` : ''}`
  }
  return `${c.user}@${c.host}${c.port !== 22 ? `:${c.port}` : ''}:${c.path}`
}

/** The form's fields for Change, never a secret: the key ID (a name for the key, like a user name) but not its secret. */
function settingsOf(c: OffsiteConfig) {
  return c.kind === 's3'
    ? { endpoint: c.endpoint, bucket: c.bucket, prefix: c.prefix ?? '', keyId: c.keyId }
    : { host: c.host, port: c.port, user: c.user, path: c.path, hostKey: c.hostKey }
}

/**
 * Tell the page where copies go (backup_settings), as this service holds it: after a save, and as the service starts,
 * so a database restored from another machine's backup, or a /state that was lost, never says copies go somewhere
 * they don't. `fresh` (a new place, or none) forgets the last copy and each backup's, which were somewhere else.
 */
async function publishOffsite(q: { query: (sql: string, values?: unknown[]) => Promise<unknown> }, c: OffsiteConfig | null, fresh: boolean, tested: boolean) {
  await q.query(
    `update backup_settings set offsite_kind = $1, offsite_label = $2, offsite_settings = $3, offsite_host_key = $4,
       offsite_keep_days = coalesce($5, offsite_keep_days), offsite_private = coalesce($6, offsite_private), offsite_no_delete = $7,
       offsite_tested_at = case when $8 then now() when $1::text is null then null else offsite_tested_at end
       ${fresh ? ', offsite_last_at = null, offsite_last_ok = null, offsite_last_bytes = null, offsite_last_reason = null, offsite_last_error = null' : ''}
     where id = 1`,
    [c?.kind ?? null, c ? labelOf(c) : null, c ? settingsOf(c) : null, c?.hostKey ?? null, c?.keepDays ?? null, c?.onMyNetwork ?? null, c?.noDelete ?? false, tested])
  if (fresh) await q.query(`update instance_backups set offsite_state = null, offsite_at = null, offsite_bytes = null where offsite_state is not null`)
}

/** As the service starts: the page's word on where copies go made to match /state. */
export async function reconcileOffsite() {
  const c = tools.restic ? await readOffsite() : null
  const { rows } = await db().query(`select offsite_kind, offsite_label from backup_settings where id = 1`)
  const now = rows[0] as { offsite_kind: string | null; offsite_label: string | null } | undefined
  if (!now) return
  if (!c && now.offsite_kind === null) return
  if (c && now.offsite_kind === c.kind && now.offsite_label === labelOf(c)) {
    await publishOffsite(db(), c, false, false)
    return
  }
  await publishOffsite(db(), c, true, false)
  if (!c) console.log('Copies off the machine aren’t set up in this service’s /state, so the page no longer says they are.')
}

// ---------------------------------------------------------------- where a copy may connect

/**
 * The networks this service is on itself (its Compose network, the machine's address on it), Docker's bridge, and the
 * machine's own addresses (0.10.0: deploy/.env's HOST_ADDRESSES, its LAN and public addresses as deploy/setup.sh,
 * update.sh and voice.sh last found them), which no switch opens: a copy sent there wouldn't leave the machine, and
 * would reach whatever else listens on it.
 */
export async function ownNetworks(): Promise<[number[], number][]> {
  const nets: [number[], number][] = [[parseIP('172.17.0.0')!, 16]]
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal || !a.cidr) continue
      const [ip, bits] = a.cidr.split('/')
      const bytes = parseIP(ip!)
      if (bytes) nets.push([bytes, Number(bits)])
    }
  }
  return nets.concat(hostAddresses(await envSetting('HOST_ADDRESSES')))
}

/** HOST_ADDRESSES as written ("192.168.1.10 203.0.113.7 2001:db8::10", spaces or commas), each its own /32 or /128. */
export function hostAddresses(value: string | undefined): [number[], number][] {
  const nets: [number[], number][] = []
  for (const word of (value ?? '').split(/[\s,]+/)) {
    const bytes = word ? parseIP(word.replace(/^\[|\]$/g, '')) : null
    if (bytes) nets.push([bytes, bytes.length * 8])
  }
  return nets
}

/**
 * The address to connect to for `host`, judged now: the name resolved here, every address it gave judged (one refused
 * refuses the name), and the first returned. Throws OffsiteError('address') with the reason in plain words.
 */
export async function resolveChecked(host: string, onMyNetwork: boolean): Promise<string> {
  const judged = judgeHost(host, onMyNetwork)
  if (!judged.ok) throw new OffsiteError('address', judged.message)
  const own = await ownNetworks()
  if (judged.ip) {
    const why = judgeResolved(judged.name, judged.ip, judged.name, onMyNetwork, own)
    if (why) throw new OffsiteError('address', why)
    return judged.name
  }
  let found: { address: string }[]
  try {
    found = await lookup(judged.name, { all: true, verbatim: true })
  } catch (err) {
    throw new OffsiteError('network', `${judged.name} couldn’t be found (${(err as { code?: string }).code ?? 'no address'}). Check the address.`)
  }
  if (!found.length) throw new OffsiteError('network', `${judged.name} couldn’t be found. Check the address.`)
  for (const f of found) {
    const bytes = parseIP(f.address)
    const why = bytes ? judgeResolved(judged.name, bytes, f.address, onMyNetwork, own) : `${judged.name} gave an address that couldn’t be read.`
    if (why) throw new OffsiteError('address', why)
  }
  return found[0]!.address
}

/**
 * restic's only way out to a bucket: an HTTPS CONNECT proxy on 127.0.0.1 that tunnels to the bucket's own host and
 * port, judged as it connects, and refuses anything else (another host, plain HTTP, a cloud's metadata service that a
 * credentials chain might try). A refusal is the end of the run: `onStop` kills restic, which would otherwise retry for
 * minutes. With `failFast` (a test), not reaching the host at all ends it too.
 */
async function openGate(host: string, port: number, onMyNetwork: boolean, failFast: boolean, onStop: (e: OffsiteError) => void, bucket?: string) {
  // The bucket's own host, and the same host with the bucket in front (the S3 client names some providers' buckets
  // that way, Amazon's among them): nothing else
  const allowed = new Set([host.toLowerCase(), ...(bucket && !host.includes(':') ? [`${bucket}.${host}`.toLowerCase()] : [])])
  let stopped: OffsiteError | null = null
  const sockets = new Set<net.Socket>()
  const stop = (e: OffsiteError) => { if (!stopped) { stopped = e; onStop(e) } }
  const server = http.createServer((req, res) => {
    stop(new OffsiteError('address', `It asked for ${String(req.url).slice(0, 80)} over plain HTTP, which copies never use, so it was stopped.`))
    res.writeHead(403).end()
  })
  server.on('connect', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    sockets.add(client)
    client.on('error', () => {})
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '')
    const asked = m?.[1]!.replace(/^\[|\]$/g, '').toLowerCase()
    if (!m || !allowed.has(asked!) || Number(m[2]) !== port) {
      stop(new OffsiteError('address', `It tried to reach ${String(req.url).slice(0, 80)} instead of the bucket’s address, so it was stopped.`))
      client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
      return
    }
    resolveChecked(asked!, onMyNetwork).then((ip) => {
      const upstream = net.connect({ host: ip, port })
      sockets.add(upstream)
      upstream.setTimeout(20_000, () => upstream.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })))
      upstream.once('connect', () => {
        upstream.setTimeout(0)
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        upstream.pipe(client)
        client.pipe(upstream)
      })
      upstream.on('error', (err: NodeJS.ErrnoException) => {
        if (failFast) stop(new OffsiteError('network', `Couldn’t reach ${host}${port !== 443 ? `:${port}` : ''} (${err.code ?? err.message}).`))
        client.destroy()
      })
      client.on('close', () => upstream.destroy())
    }, (err: unknown) => {
      stop(err instanceof OffsiteError ? err : new OffsiteError('address', String(err)))
      client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}`,
    stopped: () => stopped,
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()) }),
  }
}

/** The algorithms SSH may accept the pinned key under, by its type */
const algorithmsFor = (type: string) => (type === 'ssh-rsa' ? 'rsa-sha2-512,rsa-sha2-256' : type)

/** The ssh command restic runs for SFTP: this service's key, the pinned host key only, to the address judged just now. */
function sshCommand(c: OffsiteConfig, ip: string, knownHosts: string) {
  const type = c.hostKeyLine?.split(' ')[0] ?? 'ssh-ed25519'
  return ['ssh', '-F', '/dev/null', '-i', files.sshKey(), '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', `UserKnownHostsFile=${knownHosts}`, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=yes', '-o', `HostKeyAlias=${HOST_ALIAS}`,
    '-o', `HostKeyAlgorithms=${algorithmsFor(type)}`, '-o', 'UpdateHostKeys=no', '-o', 'BatchMode=yes', '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=4', '-o', 'LogLevel=ERROR',
    '-p', String(c.port), '-l', c.user!, ip, '-s', 'sftp']
}

/**
 * What ssh itself says when it won't connect (Permission denied, Host key verification failed), asked alone. restic
 * passes ssh's words on through a pipe it may close first on a busy machine ("read |0: file already closed"), leaving
 * only "unable to start the sftp session", or the first line of ssh's warning: then plain() couldn't tell a refused
 * key or a changed host key from any other error. With nothing on its standard input, a session that does start ends
 * at once. Asked only when restic's words carry none of ssh's own (SSH_WORDS).
 */
const SSH_WORDS = /Permission denied|Host key verification failed|Connection refused|Connection timed out|Connection closed|Could not resolve|No route to host|Network is unreachable/i
function sshSays(command: string[], env: Record<string, string>, children: Set<ChildProcess>) {
  return new Promise<string>((resolve) => {
    const proc = spawn(command[0]!, command.slice(1), { env, stdio: ['ignore', 'ignore', 'pipe'] })
    children.add(proc)
    let err = ''
    proc.stderr!.setEncoding('utf8').on('data', (d: string) => { if (err.length < 20_000) err += d })
    const timer = setTimeout(() => proc.kill('SIGKILL'), 30_000)
    proc.on('error', (e) => { err += String(e) })
    proc.on('close', () => { clearTimeout(timer); children.delete(proc); resolve(err) })
  })
}

export interface Run { code: number | null; out: string; err: string; stopped: OffsiteError | null; timedOut: boolean }

/**
 * Run restic against the repository: through the gate for a bucket, through ssh to the address judged now for a
 * server. Its environment is only what it needs (the password, the bucket's keys, the gate); nothing of the
 * container's own (no credentials file, no metadata service). Killed after `timeoutMs`, or as soon as the gate refuses.
 */
export async function restic(c: OffsiteConfig, args: string[], opts: { timeoutMs?: number; failFast?: boolean; children?: Set<ChildProcess>; knownHosts?: string; stdin?: string; onLine?: (line: string) => void } = {}): Promise<Run> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/tmp', TMPDIR: '/tmp', RESTIC_PASSWORD: c.password, RESTIC_CACHE_DIR: files.cache(), RESTIC_PROGRESS_FPS: '1',
  }
  // Certificates from somewhere else than the system's (tests: a test CA), as the operator set it for the container
  if (process.env.SSL_CERT_FILE) env.SSL_CERT_FILE = process.env.SSL_CERT_FILE
  let child: ChildProcess | null = null
  let early: OffsiteError | null = null
  const killNow = (e: OffsiteError) => { early ??= e; child?.kill('SIGKILL') }
  let gate: Awaited<ReturnType<typeof openGate>> | null = null
  const extra: string[] = []
  let ssh: string[] | null = null
  if (c.kind === 's3') {
    const where = parseBucketAddress(c.endpoint!)
    if (!where.ok) throw new OffsiteError('address', where.message)
    gate = await openGate(where.host, where.port, c.onMyNetwork, !!opts.failFast, killNow, c.bucket)
    Object.assign(env, {
      HTTPS_PROXY: gate.url, HTTP_PROXY: gate.url, https_proxy: gate.url, http_proxy: gate.url, NO_PROXY: '', no_proxy: '',
      AWS_ACCESS_KEY_ID: c.keyId!, AWS_SECRET_ACCESS_KEY: c.secret!, AWS_SHARED_CREDENTIALS_FILE: '/dev/null', AWS_CONFIG_FILE: '/dev/null', AWS_EC2_METADATA_DISABLED: 'true',
    })
  } else {
    const ip = await resolveChecked(c.host!, c.onMyNetwork)
    ssh = sshCommand(c, ip, opts.knownHosts ?? files.knownHosts())
    extra.push('-o', `sftp.command=${ssh.join(' ')}`)
  }
  try {
    const run = await new Promise<Run>((resolve) => {
      const proc = spawn(config.resticBin, ['-r', location(c), ...extra, ...args], { env, stdio: [opts.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
      child = proc
      ;(opts.children ?? jobChildren).add(proc)
      let out = '', err = '', buffered = '', timedOut = false
      proc.stdout!.setEncoding('utf8').on('data', (d: string) => {
        if (out.length < 1_000_000) out += d
        if (!opts.onLine) return
        buffered += d
        let i: number
        while ((i = buffered.indexOf('\n')) >= 0) { opts.onLine(buffered.slice(0, i)); buffered = buffered.slice(i + 1) }
      })
      proc.stderr!.setEncoding('utf8').on('data', (d: string) => { if (err.length < 200_000) err += d })
      if (opts.stdin !== undefined) proc.stdin!.end(opts.stdin)
      const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; proc.kill('SIGKILL') }, opts.timeoutMs) : null
      proc.on('error', (e) => { err += String(e) })
      proc.on('close', (code) => {
        if (timer) clearTimeout(timer)
        ;(opts.children ?? jobChildren).delete(proc)
        resolve({ code, out, err, stopped: early ?? gate?.stopped() ?? null, timedOut })
      })
    })
    if (ssh && run.code !== 0 && !run.stopped && !run.timedOut && /unable to start the sftp session/.test(run.err) && !SSH_WORDS.test(run.err)) {
      run.err += `\nssh: ${(await sshSays(ssh, { PATH: env.PATH!, HOME: env.HOME!, TMPDIR: env.TMPDIR! }, opts.children ?? jobChildren)).trim()}`
    }
    return run
  } finally {
    await gate?.close()
  }
}

// ---------------------------------------------------------------- what went wrong, in plain words

const lastLines = (s: string) => s.trim().split('\n').filter((l) => !/^(Fatal: )?$/.test(l)).slice(-2).join(' ').replace(/\s+/g, ' ').slice(0, 300)

// ssh's words when the server closed the connection before it could sign in (0.10.0, K1e): during the key exchange
// ("kex_exchange_identification: Connection closed by remote host") or just after ("Connection closed by 203.0.113.5 port
// 22"). What an SSH server says when it is refusing this address for a while after failed tries (sshd's MaxStartups and
// PerSourcePenalties, fail2ban), which "Couldn't reach" sent the Creator looking at the address and whether it was up.
const SSH_CLOSED = /kex_exchange_identification: Connection closed|Connection closed by (remote host|\S+ port \d+)/i
const closedEarly = (host: string) => new OffsiteError('network', `${host} closed the connection before Slandr could sign in: it may be refusing this address for a little while after failed tries. Wait a minute and try again.`)

/** A failed restic run in the Creator's words, with its reason in a word. (Exported for its test.) */
export function plain(c: OffsiteConfig, run: Run): OffsiteError {
  if (run.stopped) return run.stopped
  const e = run.err
  const where = c.kind === 's3' ? (parseBucketAddress(c.endpoint!).ok ? (parseBucketAddress(c.endpoint!) as { host: string }).host : c.endpoint!) : c.host!
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|host key for .* has changed|no matching host key type found/i.test(e)) {
    return new OffsiteError('host-key', `${c.host}’s key isn’t the one you pinned (${c.hostKey}), so nothing was sent. If that server was reinstalled, set the copy up again and check its new key; if it wasn’t, someone may be in the way.`)
  }
  if (/Permission denied \(publickey/i.test(e)) return new OffsiteError('auth', `${c.host} refused Slandr’s key. Add the key shown on this page to ~/.ssh/authorized_keys for ${c.user} there.`)
  const code = /\b(AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|InvalidToken|ExpiredToken|AllAccessDisabled)\b/.exec(e)?.[1]
    ?? (/signature we calculated does not match/i.test(e) ? 'SignatureDoesNotMatch' : /Access Denied/i.test(e) ? 'AccessDenied' : /access key Id you provided does not exist/i.test(e) ? 'InvalidAccessKeyId' : null)
  if (code) return new OffsiteError('auth', `The bucket refused the key (${code}). Check the key ID and secret, and that the key may read and write ${c.bucket}.`)
  if (/NoSuchBucket|bucket does not exist/i.test(e)) return new OffsiteError('bucket', `There’s no bucket named ${c.bucket} there, and the key can’t make one. Make it with your provider first.`)
  if (/x509:|certificate (is not|signed by unknown|has expired)|tls: /i.test(e)) return new OffsiteError('tls', `${where}’s certificate isn’t one this machine trusts (${lastLines(e).replace(/^.*?(x509|tls): /, '$1: ').slice(0, 160)}).`)
  if (/No such file or directory|no such file/i.test(e) && c.kind === 'sftp') return new OffsiteError('error', `The folder ${c.path} isn’t there on ${c.host}, or ${c.user} can’t write to it. Make it first.`)
  if (/no such host/i.test(e)) return new OffsiteError('network', `${where} couldn’t be found. Check the address.`)
  if (c.kind === 'sftp' && !run.timedOut && SSH_CLOSED.test(e) && !/connection refused|timed out|no route to host|network is unreachable/i.test(e)) {
    return closedEarly(c.host!)
  }
  if (run.timedOut || /connection refused|i\/o timeout|timed out|deadline exceeded|network is unreachable|no route to host|connection reset|Connection closed|subprocess ssh: exit status 255/i.test(e)) {
    return new OffsiteError('network', `Couldn’t reach ${where}${run.timedOut ? ': it didn’t answer in time' : ''}. Check the address and that it’s up.`)
  }
  if (run.code === 12) return new OffsiteError('password', 'There’s already a restic repository there that this instance’s key can’t open (another instance’s, or one made with a key this one no longer has). Choose an empty folder.')
  return new OffsiteError('error', `restic stopped with an error${run.code !== null ? ` (${run.code})` : ''}: ${lastLines(e) || 'it said nothing'}.`)
}


// ---------------------------------------------------------------- the host key

const typeWord = (type: string) => (type === 'ssh-ed25519' ? 'ED25519' : type.startsWith('ecdsa-') ? 'ECDSA' : type === 'ssh-rsa' ? 'RSA' : type)
const fingerprint = (blob: string) => `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`

/** The host keys a server says it has, judged as it connects: its type, fingerprint and the key line. ED25519 first. */
export async function scanHostKeys(host: string, port: number, onMyNetwork: boolean) {
  const ip = await resolveChecked(host, onMyNetwork)
  const run = await new Promise<{ out: string; err: string }>((resolve) => {
    const proc = spawn('ssh-keyscan', ['-T', '10', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', ip], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    proc.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    proc.stderr.setEncoding('utf8').on('data', (d: string) => { err += d })
    const timer = setTimeout(() => proc.kill('SIGKILL'), 25_000)
    proc.on('error', (e) => { err += String(e) })
    proc.on('close', () => { clearTimeout(timer); resolve({ out, err }) })
  })
  return keysScanned(run, host, port)
}

/** What ssh-keyscan said, as host keys, or the reason there are none in the Creator's words. (Exported for its test.) */
export function keysScanned(run: { out: string; err: string }, host: string, port: number) {
  const keys = run.out.split('\n').map((l) => /^\S+\s+(ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa)\s+([A-Za-z0-9+/]+={0,2})\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ type: typeWord(m[1]!), algorithm: m[1]!, fingerprint: fingerprint(m[2]!), line: `${m[1]} ${m[2]}` }))
    .sort((a, b) => Number(b.type === 'ED25519') - Number(a.type === 'ED25519'))
  // An SSH server that sent its banner (ssh-keyscan writes it as "# host:port SSH-2.0-…", on one stream or the other by
  // its version) and closed before giving a key: one refusing this address for a while after failed tries, as plain()
  // says when ssh meets it (0.10.0, K1e). Saving meets it here first, since the key is checked before anything signs in
  if (!keys.length && /^# \S+ SSH-\d/m.test(`${run.out}\n${run.err}`)) throw closedEarly(host)
  if (!keys.length) throw new OffsiteError('network', `${host} didn’t answer as an SSH server on port ${port}. Check the address and the port.`)
  return keys
}

// ---------------------------------------------------------------- testing a place, and saving it

/** A new repository password: "slandr-" and six groups of four (Crockford's letters and digits), 120 bits. */
function newPassword() {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const groups = Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => alphabet[randomInt(32)]).join(''))
  return `slandr-${groups.join('-')}`
}

/** Every place's password this service has had: whether the Creator was shown it decides whether it's shown now. */
type Known = Record<string, { password: string; shown: boolean }>
async function readKnown(): Promise<Known> {
  try { return JSON.parse(await readFile(files.keys(), 'utf8')) as Known } catch { return {} }
}
async function remember(place: string, password: string, shown: boolean) {
  const known = await readKnown()
  known[place] = { password, shown: shown || !!known[place]?.shown && known[place]!.password === password }
  await writeSecret(files.keys(), JSON.stringify(known))
}

// A restic run that couldn't remove a file: its own lock file, or a copy (a key without delete rights). restic says so
// and goes on (exit 0) for its lock, but a lock left behind keeps an exclusive one (forget, prune) from being taken
const deniedDelete = (e: string) => /Remove\(<[^>]+>\) failed: .*(AccessDenied|Access Denied|Forbidden|permission denied)|RemoveObject: (AccessDenied|Access Denied)/i.test(e)

/**
 * Open the repository (making it, when there's none and `make`), then write a small file into it, read it back and
 * remove it. Removing is what tells whether the key can delete: one that can't is no failure (copies then stay past
 * the days kept), and is said. restic also removes its own lock file after writing; a key that can't delete is found
 * there first (restic says so and goes on), and then the small file isn't tried. Returns how long it took.
 */
async function tryPlace(c: OffsiteConfig, make: boolean, knownHosts: string, say: (line: string) => Promise<void>) {
  const opts = { timeoutMs: 60_000, failFast: true, knownHosts }
  let opened = await restic(c, ['--no-lock', 'cat', 'config'], opts)
  let made = false
  // No repository there (restic's 10), or no bucket yet: restic init makes both, when the key may
  const none = opened.code === 10 || (c.kind === 's3' && /NoSuchBucket|bucket does not exist/i.test(opened.err))
  if (none && make) {
    await say(`no repository at ${labelOf(c)} yet: making one`)
    const init = await restic(c, ['init'], opts)
    if (init.code !== 0) throw plain(c, init)
    opened = await restic(c, ['--no-lock', 'cat', 'config'], opts)
    made = true
  } else if (none) {
    throw new OffsiteError('bucket', `The copies’ repository isn’t at ${labelOf(c)} any more. Set the copy up again.`)
  }
  if (opened.code !== 0) throw plain(c, opened)
  if (!made) await say(`opened the repository at ${labelOf(c)}`)
  const started = Date.now()
  const wrote = await restic(c, ['backup', '--stdin', '--stdin-filename', 'slandr-test.txt', '--tag', 'slandr-test', '--host', 'slandr', '--json'],
    { ...opts, stdin: `Slandr's test of copies off the machine, ${new Date().toISOString()}\n` })
  if (wrote.code !== 0) throw plain(c, wrote)
  let noDelete = deniedDelete(wrote.err)
  const listed = await restic(c, ['--no-lock', 'snapshots', '--json', '--tag', 'slandr-test'], opts)
  if (listed.code !== 0) throw plain(c, listed)
  const snapshot = /"snapshot_id":"([0-9a-f]+)"/.exec(wrote.out)?.[1]
  let found = false
  try { found = (JSON.parse(listed.out) as { id: string }[]).some((s) => s.id === snapshot) } catch { /* not JSON: found stays false */ }
  if (!found) throw new OffsiteError('error', 'A small test file was written, but reading it back didn’t find it.')
  if (!noDelete) {
    const removed = await restic(c, ['forget', snapshot!], opts)
    noDelete = removed.code !== 0 && deniedDelete(removed.err)
    if (removed.code !== 0 && !noDelete) throw plain(c, removed)
  }
  const ms = Date.now() - started
  await say(noDelete ? `wrote a small file and read it back, but couldn’t remove anything: this key can’t delete (${ms} ms)` : `wrote a small file, read it back and removed it (${ms} ms)`)
  return { ms, noDelete, made }
}

/** What the page sent, as this service checks it again (never trusting the server): the form, and the sealed secrets. */
interface SetPayload { settings: OffsiteInput | null; sealed?: string; replyKey?: string }

const say = (job: Job, print?: (line: string) => void) => async (line: string) => { print?.(line); await report(job.id, undefined, line) }

// restic and ssh runs of the job in hand, killed when the server asks it to stop (it gave up waiting): the lane is free
const jobChildren = new Set<ChildProcess>()

/**
 * Its heartbeat every 10 seconds while it runs (a job quiet for a minute is taken for one cut off by a restart), and
 * a look every 2 seconds for a stop the server asked for, which ends what's running.
 */
function heartbeat(job: Job) {
  const beat = setInterval(() => { report(job.id).catch(() => {}) }, 10_000)
  const watch = setInterval(() => {
    stopAsked(job.id).then((stop) => { if (stop) for (const child of jobChildren) child.kill('SIGKILL') }).catch(() => {})
  }, 2000)
  return () => { clearInterval(beat); clearInterval(watch); jobChildren.clear() }
}

async function fail(job: Job, err: unknown, print?: (line: string) => void) {
  const e = err instanceof OffsiteError ? err : new OffsiteError('error', `It stopped with an error: ${err instanceof Error ? err.message : String(err)}`)
  print?.(e.message)
  await report(job.id, undefined, `failed: ${e.message}`).catch(() => {})
  await db().query(
    `update instance_jobs set status = 'failed', result = $2, error = $3, finished_at = now(), heartbeat_at = now() where id = $1 and status in ('queued', 'running')`,
    [job.id, { reason: e.reason }, e.message.slice(0, 1000)])
  await notify(job.id).catch(() => {})
}

/** A sealed value opened for this job, or plain words: sealed to the key this service had before, or to another job. */
function opened(sealed: string, job: Job) {
  try {
    return JSON.parse(open(sealPrivate!, sealed, job.id)) as { secret?: string; existingKey?: string }
  } catch {
    throw new OffsiteError('error', 'The backup service’s key changed (it was made again, or its volume was replaced) since the page sealed this to it. Try again.')
  }
}

/**
 * Save where copies go, or turn them off (stop-offsite): test first, keep nothing unless the test passed. The new
 * setup is written beside the old one, then one transaction tells the page and ends the job as done, only if the page
 * is still waiting (commit); then it takes the old one's place. A repository's password made now goes back sealed to
 * the key the waiting request made, for the Creator to see once. Every place's password is kept (offsite-keys.json),
 * so setting up a place again opens the copies already there; a key the Creator already has (after moving to a new
 * machine) is tried first.
 */
export async function runSetOffsite(job: Job, print?: (line: string) => void) {
  const stopBeat = heartbeat(job)
  try {
    await setOffsite(job, print)
  } finally {
    stopBeat()
  }
}

async function setOffsite(job: Job, print?: (line: string) => void) {
  const log = say(job, print)
  const payload = job.payload as unknown as SetPayload
  // The sealed secrets leave the jobs table as soon as they're read
  await db().query(`update instance_jobs set payload = payload - 'sealed' where id = $1`, [job.id]).catch(() => {})
  const newFile = `${files.offsite()}.new`
  const newHosts = `${files.knownHosts()}.new`
  try {
    if (!tools.restic || !sealPrivate) throw new OffsiteError('error', 'This backup service can’t make copies off the machine: restic isn’t in its image. Update Slandr.')
    const current = await readOffsite()
    if (job.kind === 'stop-offsite') {
      if (current) await remember(placeOf(current), current.password, true)
      await commit(job, null, { fresh: true, extra: { off: true } }, async () => {
        await rm(files.offsite(), { force: true })
        await rm(files.knownHosts(), { force: true })
      })
      await log('copies off the machine turned off; the copies already there are left as they are, and setting the same place up again opens them')
      return
    }
    const parsed = OffsiteSchema.safeParse(payload.settings)
    if (!parsed.success) throw new OffsiteError('error', parsed.error.issues[0]?.message ?? 'The settings weren’t whole.')
    const s = parsed.data
    const secrets = payload.sealed ? opened(payload.sealed, job) : {}
    let c: OffsiteConfig
    if (s.kind === 's3') {
      const where = parseBucketAddress(s.endpoint)
      if (!where.ok) throw new OffsiteError('address', where.message)
      const judged = judgeHost(where.host, s.onMyNetwork)
      if (!judged.ok) throw new OffsiteError('address', judged.message)
      let secret = secrets.secret
      // Left empty on a change: the one held here, only for the same address and key ID
      if (!secret && current?.kind === 's3' && current.endpoint === where.origin && current.keyId === s.keyId) secret = current.secret
      if (!secret) throw new OffsiteError('auth', 'Enter the secret key.')
      c = { kind: 's3', endpoint: where.origin, bucket: s.bucket, prefix: s.prefix, keyId: s.keyId, secret, keepDays: s.keepDays, onMyNetwork: s.onMyNetwork, password: '', noDelete: false }
    } else {
      if (!tools.ssh) throw new OffsiteError('error', 'This backup service has no ssh. Update Slandr.')
      const judged = judgeHost(s.host, s.onMyNetwork)
      if (!judged.ok) throw new OffsiteError('address', judged.message)
      const keys = await scanHostKeys(judged.name, s.port, s.onMyNetwork)
      const key = keys.find((k) => k.fingerprint === s.hostKey)
      if (!key) {
        throw new OffsiteError('host-key', `${judged.name}’s key isn’t the one you checked: it says ${keys[0]!.type} ${keys[0]!.fingerprint} now. Check it again before keeping it.`)
      }
      await writeSecret(newHosts, `${HOST_ALIAS} ${key.line}\n`)
      c = { kind: 'sftp', host: judged.name, port: s.port, user: s.user, path: s.path, hostKey: `${key.type} ${key.fingerprint}`, hostKeyLine: key.line, keepDays: s.keepDays, onMyNetwork: s.onMyNetwork, password: '', noDelete: false }
    }
    // The password: the Creator's own (after a move), the same place's, one this service had for that place before
    // (set up there before, or made by a test that failed), or a new one
    const place = placeOf(c)
    const samePlace = !!current && placeOf(current) === place
    const known = (await readKnown())[place]
    let shown = true
    if (secrets.existingKey) c.password = secrets.existingKey
    else if (samePlace) c.password = current.password
    else if (known) { c.password = known.password; shown = known.shown }
    else { c.password = newPassword(); shown = false }
    // Kept before the test makes a repository with it, so a test that fails after can open it next time
    if (!secrets.existingKey && !samePlace) await remember(place, c.password, shown)
    if (samePlace) c.prunedAt = current.prunedAt
    await log(`${utc()}  testing ${labelOf(c)}${secrets.existingKey ? ' with the key you gave' : ''}`)
    let tried
    try {
      tried = await tryPlace(c, !secrets.existingKey, c.kind === 'sftp' ? newHosts : files.knownHosts(), log)
    } catch (err) {
      if (err instanceof OffsiteError && err.reason === 'password' && secrets.existingKey) throw new OffsiteError('password', 'The key you gave doesn’t open the repository there. Check it, or choose an empty folder for a new one.')
      if (err instanceof OffsiteError && err.reason === 'bucket' && secrets.existingKey) throw new OffsiteError('bucket', `There’s no repository at ${labelOf(c)} for the key you gave to open. Check the address, bucket and folder.`)
      throw err
    }
    c.noDelete = tried.noDelete
    const newKey = !shown
    if (newKey && !payload.replyKey) throw new OffsiteError('error', 'There was no way to show you the new key, so nothing was saved.')
    await writeSecret(newFile, JSON.stringify(c))
    const result = { ms: tried.ms, noDelete: tried.noDelete, made: tried.made, label: labelOf(c), newKey, ...(newKey && { sealedKey: seal(payload.replyKey!, c.password, job.id) }) }
    // Leaving a place: its password kept, for coming back
    if (current && !samePlace) await remember(placeOf(current), current.password, true)
    await commit(job, c, { fresh: !samePlace, extra: result }, async () => {
      await rename(newFile, files.offsite())
      if (c.kind === 'sftp') await rename(newHosts, files.knownHosts())
      else await rm(files.knownHosts(), { force: true })
      await remember(place, c.password, true)
    })
    await log(`saved: copies go to ${labelOf(c)}, kept ${c.keepDays} days`)
  } catch (err) {
    await rm(newFile, { force: true }).catch(() => {})
    await rm(newHosts, { force: true }).catch(() => {})
    await fail(job, err, print)
  }
}

/**
 * One transaction: the page told, the job done; then `after`. Only while the page is still waiting for it: the
 * server marks the job every half second as it waits (payload.waiting), so a server that restarted or gave up (and
 * asked it to stop) leaves the mark old, and nothing is saved, rather than a setup whose key nobody saw.
 */
async function commit(job: Job, c: OffsiteConfig | null, how: { fresh: boolean; extra: Record<string, unknown> }, after: () => Promise<void>) {
  const client = await db().connect()
  let ended = false
  try {
    await client.query('begin')
    await publishOffsite(client, c, how.fresh, c !== null)
    const { rowCount } = await client.query(
      `update instance_jobs set status = 'done', result = $2, finished_at = now(), heartbeat_at = now()
       where id = $1 and status = 'running' and stop_requested_at is null
         and (payload->>'waiting')::timestamptz > now() - interval '10 seconds'`, [job.id, how.extra])
    if (!rowCount) {
      await client.query('rollback')
      throw new OffsiteError('error', 'The page stopped waiting before it finished (the server restarted, or it took too long), so nothing was saved. Try again.')
    }
    await client.query('commit')
    ended = true
  } catch (err) {
    if (!ended) await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  await after()
  await notify(job.id).catch(() => {})
}

/**
 * A new key for the copies (the Creator lost the one shown, or wasn't there to keep it): restic adds a key with a
 * new password, the setup is saved with it (only while the page waits, as a save is), then the old key is removed,
 * so the old password opens nothing. If saving is refused, the new key is removed instead and nothing changed.
 */
export async function runNewKey(job: Job, print?: (line: string) => void) {
  const log = say(job, print)
  const stopBeat = heartbeat(job)
  const passwordFile = path.join('/tmp', `slandr-new-key-${job.id}`)
  try {
    const c = await readOffsite()
    if (!c || !tools.restic) throw new OffsiteError('error', 'Copies off the machine aren’t set up.')
    const replyKey = (job.payload as { replyKey?: unknown }).replyKey
    if (typeof replyKey !== 'string') throw new OffsiteError('error', 'There was no way to show you the new key, so nothing was changed.')
    const opts = { timeoutMs: 60_000, failFast: true }
    const keys = await restic(c, ['key', 'list', '--json'], opts)
    if (keys.code !== 0) throw plain(c, keys)
    let oldId: string | undefined
    try { oldId = (JSON.parse(keys.out) as { id: string; current: boolean }[]).find((k) => k.current)?.id } catch { /* below */ }
    if (!oldId) throw new OffsiteError('error', 'restic didn’t say which key this service uses.')
    const password = newPassword()
    await writeFile(passwordFile, password, { mode: 0o600 })
    const added = await restic(c, ['key', 'add', '--new-password-file', passwordFile], opts)
    if (added.code !== 0) throw plain(c, added)
    await log(`${utc()}  a new key added to the copies at ${labelOf(c)}`)
    const next = { ...c, password }
    await writeSecret(`${files.offsite()}.new`, JSON.stringify(next))
    try {
      await commit(job, next, { fresh: false, extra: { newKey: true, label: labelOf(c), sealedKey: seal(replyKey, password, job.id) } }, async () => {
        await rename(`${files.offsite()}.new`, files.offsite())
        await remember(placeOf(c), password, true)
      })
    } catch (err) {
      // Not saved: the new key taken out again, with the old one that still opens everything
      const listed = await restic(next, ['key', 'list', '--json'], opts)
      const newId = (() => { try { return (JSON.parse(listed.out) as { id: string; current: boolean }[]).find((k) => k.current)?.id } catch { return undefined } })()
      if (newId) await restic(c, ['key', 'remove', newId], opts)
      await rm(`${files.offsite()}.new`, { force: true })
      throw err
    }
    const removed = await restic(next, ['key', 'remove', oldId], opts)
    await log(removed.code === 0 ? 'the old key removed: it opens nothing now' : `the old key couldn’t be removed (${lastLines(removed.err)}): it still opens the copies`)
    // Said on the job (the request waits for it): whether the key shown before still opens the copies
    await db().query(`update instance_jobs set result = result || jsonb_build_object('oldKeyRemoved', $2::boolean) where id = $1`, [job.id, removed.code === 0])
    await notify(job.id).catch(() => {})
  } catch (err) {
    await fail(job, err, print)
  } finally {
    await rm(passwordFile, { force: true }).catch(() => {})
    stopBeat()
  }
}

/** Test where copies go now, changing nothing but what the test found (it can't delete, and when it passed). */
export async function runTestOffsite(job: Job, print?: (line: string) => void) {
  const log = say(job, print)
  const stopBeat = heartbeat(job)
  try {
    const c = await readOffsite()
    if (!c || !tools.restic) throw new OffsiteError('error', 'Copies off the machine aren’t set up.')
    await log(`${utc()}  testing ${labelOf(c)}`)
    const tried = await tryPlace(c, false, files.knownHosts(), log)
    if (tried.noDelete !== c.noDelete) await writeSecret(files.offsite(), JSON.stringify({ ...c, noDelete: tried.noDelete }))
    await db().query(`update backup_settings set offsite_tested_at = now(), offsite_no_delete = $1 where id = 1`, [tried.noDelete])
    await db().query(`update instance_jobs set status = 'done', result = $2, finished_at = now(), heartbeat_at = now() where id = $1 and status = 'running'`,
      [job.id, { ms: tried.ms, noDelete: tried.noDelete, label: labelOf(c) }])
    await notify(job.id).catch(() => {})
  } catch (err) {
    await fail(job, err, print)
  } finally {
    stopBeat()
  }
}

/** What key an SSH server says it has, before the Creator pins it (the page shows the fingerprint to check). */
export async function runScanHostKey(job: Job, print?: (line: string) => void) {
  const stopBeat = heartbeat(job)
  try {
    const p = job.payload as { host?: unknown; port?: unknown; onMyNetwork?: unknown }
    if (typeof p.host !== 'string' || typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) throw new OffsiteError('error', 'Enter the server and its port.')
    if (!tools.ssh) throw new OffsiteError('error', 'This backup service has no ssh. Update Slandr.')
    const keys = await scanHostKeys(p.host, p.port, p.onMyNetwork === true)
    await db().query(`update instance_jobs set status = 'done', result = $2, finished_at = now(), heartbeat_at = now() where id = $1 and status = 'running'`,
      [job.id, { keys: keys.map((k) => ({ type: k.type, fingerprint: k.fingerprint })) }])
    await notify(job.id).catch(() => {})
  } catch (err) {
    await fail(job, err, print)
  } finally {
    stopBeat()
  }
}

const utc = (d = new Date()) => `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`

// ---------------------------------------------------------------- a backup's copy

export interface CopyResult { ok: boolean; bytes: number | null; seconds: number; reason: OffsiteFailure | null; message: string | null }

/**
 * Send one backup off the machine, after it's finished here: its database.dump, env and VERSION, and the uploads
 * themselves (not uploads.tar.gz: restic sends only the files that changed since the last copy, which a gzip can't
 * let it find), without archives waiting for an import or half-written files. Then, once a day, the copies older than
 * the days kept are removed there, after restic's check that what's there reads back. Its outcome is written to the
 * backup's row and the page's last copy; a failed copy leaves the backup here whole.
 */
export async function copyOff(stamp: string, dir: string, opts: { children: Set<ChildProcess>; onProgress: (p: { percent?: number; done?: number; total?: number; secondsLeft?: number }) => void; say: (line: string) => Promise<void>; stopping?: () => boolean }): Promise<CopyResult | null> {
  const c = tools.restic ? await readOffsite() : null
  if (!c) return null
  const started = Date.now()
  let result: CopyResult
  try {
    const paths: string[] = []
    for (const f of ['database.dump', 'env', 'VERSION']) if (await exists(path.join(dir, f))) paths.push(path.join(dir, f))
    if (config.storageDriver === 'disk') paths.push(config.uploadsDir)
    await opts.say(`copying it off the machine to ${labelOf(c)}`)
    // The last copy is its parent, though its paths differ (each backup's folder has its own name): the uploads then
    // aren't read again where they haven't changed
    const latest = await restic(c, ['--no-lock', 'snapshots', '--json', '--tag', 'slandr', '--host', 'slandr', '--latest', '1'], { timeoutMs: 120_000, children: opts.children })
    if (latest.code !== 0) throw plain(c, latest)
    let parent: string | undefined
    try { parent = (JSON.parse(latest.out) as { id: string }[]).at(-1)?.id } catch { /* none */ }
    let summary: { data_added?: number; data_added_packed?: number } = {}
    const run = await restic(c, ['backup', '--json', '--tag', 'slandr', '--host', 'slandr', ...(parent ? ['--parent', parent] : []),
      '--exclude', path.join(config.uploadsDir, '.imports'), '--exclude', path.join(config.uploadsDir, '.video'), '--exclude', '*.tmp', ...paths], {
      children: opts.children,
      onLine: (line) => {
        let m: { message_type?: string; percent_done?: number; bytes_done?: number; total_bytes?: number; seconds_remaining?: number } & typeof summary
        try { m = JSON.parse(line) } catch { return }
        if (m.message_type === 'status') opts.onProgress({ percent: Math.min(99, Math.round((m.percent_done ?? 0) * 100)), done: m.bytes_done, total: m.total_bytes, secondsLeft: m.seconds_remaining })
        else if (m.message_type === 'summary') summary = m
      },
    })
    // 3: some files couldn't be read (an upload removed while it was read); the copy is made all the same
    if (run.code !== 0 && run.code !== 3) throw plain(c, run)
    if (run.code === 3) await opts.say(`some files couldn’t be read as they were copied: ${lastLines(run.err)}`)
    // restic couldn't remove its own lock file: the key can't delete (found here, if the test didn't)
    if (deniedDelete(run.err) && !c.noDelete) {
      c.noDelete = true
      await writeSecret(files.offsite(), JSON.stringify({ ...((await readOffsite()) ?? c), noDelete: true }))
      await db().query(`update backup_settings set offsite_no_delete = true where id = 1`)
    }
    const bytes = summary.data_added_packed ?? summary.data_added ?? 0
    result = { ok: true, bytes, seconds: Math.round((Date.now() - started) / 1000), reason: null, message: null }
    await opts.say(`copied off the machine: ${size(bytes)} sent in ${Math.round((Date.now() - started) / 1000)} s`)
    await removeOld(c, opts)
  } catch (err) {
    let e = err instanceof OffsiteError ? err : new OffsiteError('error', err instanceof Error ? err.message : String(err))
    // Killed because it was asked to stop, or the service is stopping (an update, a restart): said so, not as restic's error
    if (opts.stopping?.()) e = new OffsiteError('error', 'Stopped before the copy off the machine finished. The backup on this machine is whole; the next one is copied as usual.')
    result = { ok: false, bytes: null, seconds: Math.round((Date.now() - started) / 1000), reason: e.reason, message: e.message }
    await opts.say(`the copy off the machine failed: ${e.message}`)
  }
  await db().query(`update instance_backups set offsite_state = $2, offsite_at = now(), offsite_bytes = $3 where stamp = $1`, [stamp, result.ok ? 'copied' : 'failed', result.bytes])
  await db().query(`update backup_settings set offsite_last_at = now(), offsite_last_ok = $1, offsite_last_bytes = $2, offsite_last_reason = $3, offsite_last_error = $4 where id = 1`,
    [result.ok, result.bytes, result.reason, result.message])
  return result
}

/** Once a day: the copies older than the days kept removed there, after a check that the repository reads back. */
async function removeOld(c: OffsiteConfig, opts: { children: Set<ChildProcess>; say: (line: string) => Promise<void> }) {
  if (c.prunedAt && Date.now() - new Date(c.prunedAt).getTime() < 20 * 3600_000) return
  if (c.noDelete) {
    // Nothing can be removed with this key, and the lock files it couldn't remove would only make restic's check and
    // prune say the repository is locked: said once a day instead
    await opts.say(`copies older than ${c.keepDays} days stay there: this key can’t delete`)
    await writeSecret(files.offsite(), JSON.stringify({ ...((await readOffsite()) ?? c), prunedAt: new Date().toISOString() }))
    return
  }
  const checked = await restic(c, ['check'], { children: opts.children, timeoutMs: 30 * 60_000 })
  if (checked.code !== 0) {
    await opts.say(`restic’s check of the copies found a problem, so no old copy was removed: ${lastLines(checked.err)}`)
    return
  }
  // By host alone: each backup's folder has its own name, and grouped by paths no copy would ever be old
  let pruned = await restic(c, ['forget', '--tag', 'slandr', '--host', 'slandr', '--group-by', 'host', '--keep-within', `${c.keepDays}d`, '--prune'], { children: opts.children, timeoutMs: 60 * 60_000 })
  if (pruned.code === 11) {
    // A lock left by a run that was cut off (the container stopped mid-copy): the stale ones removed, and once more
    await restic(c, ['unlock'], { children: opts.children, timeoutMs: 120_000 })
    pruned = await restic(c, ['forget', '--tag', 'slandr', '--host', 'slandr', '--group-by', 'host', '--keep-within', `${c.keepDays}d`, '--prune'], { children: opts.children, timeoutMs: 60 * 60_000 })
  }
  if (pruned.code !== 0) {
    await opts.say(deniedDelete(pruned.err)
      ? `copies older than ${c.keepDays} days stay there: the key can’t delete`
      : `old copies couldn’t be removed there: ${lastLines(pruned.err)}`)
    return
  }
  await opts.say(`checked the copies there, and removed those older than ${c.keepDays} days`)
  await writeSecret(files.offsite(), JSON.stringify({ ...((await readOffsite()) ?? c), prunedAt: new Date().toISOString() }))
}
