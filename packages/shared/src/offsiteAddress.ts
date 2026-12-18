/**
 * Where a backup's copy off the machine may go (0.9.18, Instance admin → Backups). The backup service sends copies to
 * an address on the public internet; to a private one (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7, a name with
 * no dot or under .lan, .local, .home.arpa…) only when the Creator turns on "This address is on my own network"; and
 * never to the machine itself (loopback), a link-local address (where clouds keep their metadata service,
 * 169.254.169.254), multicast or reserved ranges, or one of Slandr's own services on the Compose network (postgres,
 * redis, server…), whatever the switch says. A copy that could be pointed anywhere would let a stolen Creator session
 * read the Compose network or a cloud's credentials through the backup service.
 *
 * The server judges what the page sends (literal addresses, and names it can judge without asking DNS); the backup
 * service judges again every time it connects, with the address each name resolves to at that moment (a name that
 * resolved to a public address when it was saved can resolve to 127.0.0.1 later), and adds the networks it's on
 * itself (the Compose network, and the machine's address on it).
 *
 * The refusals are in the language of the `t` given (0.9.20: the server passes the asker's); without one, in English,
 * as the backup service writes them. An address's `why` is a phrase for the catalog, translated into the refusal.
 */
import { tk } from './i18n/index.js'
import { inEnglish, type Translate } from './i18n/words.js'

export type AddressClass = 'public' | 'private' | 'never'

/** Slandr's own services by their Compose names (deploy/compose.yml, and development's docker-compose.yml). */
export const COMPOSE_SERVICE_NAMES = ['postgres', 'redis', 'server', 'web', 'backup', 'livekit', 'caddy', 'cloudflared', 'claude-bot', 'seaweedfs', 'mailpit', 'minio']

// Names that are only ever on a home or office network
const PRIVATE_SUFFIXES = ['.local', '.lan', '.home', '.home.arpa', '.localdomain', '.intranet', '.internal.lan', '.corp', '.private']

/** 1.2.3.4 → [1, 2, 3, 4]; null for anything else (leading zeros, hex, fewer parts: forms some resolvers read as octal or as one number). */
export function parseIPv4(s: string): number[] | null {
  const parts = s.split('.')
  if (parts.length !== 4) return null
  const bytes: number[] = []
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null
    const n = Number(p)
    if (n > 255) return null
    bytes.push(n)
  }
  return bytes
}

/** An IPv6 address (without brackets or a zone) as its 16 bytes; null when it isn't one. */
export function parseIPv6(s: string): number[] | null {
  if (!s.includes(':') || s.includes('%')) return null
  let head = s
  // An IPv4 address in its last 32 bits (::ffff:127.0.0.1): written as the two groups it is
  const lastColon = s.lastIndexOf(':')
  if (s.slice(lastColon + 1).includes('.')) {
    const tail4 = parseIPv4(s.slice(lastColon + 1))
    if (!tail4) return null
    head = `${s.slice(0, lastColon + 1)}${((tail4[0]! << 8) | tail4[1]!).toString(16)}:${((tail4[2]! << 8) | tail4[3]!).toString(16)}`
  }
  const halves = head.split('::')
  if (halves.length > 2) return null
  const words = (part: string) => (part === '' ? [] : part.split(':'))
  const left = words(halves[0]!)
  const right = halves.length === 2 ? words(halves[1]!) : []
  const all = [...left, ...right]
  if (all.some((w) => !/^[0-9a-f]{1,4}$/i.test(w))) return null
  const missing = 8 - all.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null
  const groups = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right].map((w) => parseInt(w, 16))
  return groups.flatMap((g) => [g >> 8, g & 0xff])
}

/** A literal address (IPv4, or IPv6 with or without brackets) as bytes, or null when it's a name. */
export function parseIP(s: string): number[] | null {
  const bare = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s
  return parseIPv4(bare) ?? parseIPv6(bare)
}

/** Whether `ip` is inside `net`/`bits` (both IPv4 or both IPv6, as bytes). */
export function inNetwork(ip: number[], net: number[], bits: number) {
  if (ip.length !== net.length) return false
  for (let i = 0; i < ip.length && bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff
    if ((ip[i]! & mask) !== (net[i]! & mask)) return false
  }
  return true
}

const v4 = (cidr: string): [number[], number] => { const [a, b] = cidr.split('/'); return [parseIPv4(a!)!, Number(b)] }
const v6 = (cidr: string): [number[], number] => { const [a, b] = cidr.split('/'); return [parseIPv6(a!)!, Number(b)] }

/** Why an address is never sent to, by range: said to the Creator in plain words. */
const NEVER_V4: [[number[], number], string][] = [
  [v4('127.0.0.0/8'), tk('this machine itself')],
  [v4('169.254.0.0/16'), tk('a link-local address, where clouds keep their metadata service')],
  [v4('100.100.100.200/32'), tk('a cloud’s metadata service')],
  [v4('0.0.0.0/8'), tk('not an address anything answers on')],
  [v4('192.0.0.0/24'), tk('a reserved address')],
  [v4('192.0.2.0/24'), tk('an address kept for examples')],
  [v4('198.51.100.0/24'), tk('an address kept for examples')],
  [v4('203.0.113.0/24'), tk('an address kept for examples')],
  [v4('224.0.0.0/4'), tk('a multicast address')],
  [v4('240.0.0.0/4'), tk('a reserved address')],
]
const PRIVATE_V4: [number[], number][] = [v4('10.0.0.0/8'), v4('172.16.0.0/12'), v4('192.168.0.0/16'), v4('100.64.0.0/10'), v4('198.18.0.0/15')]
const NEVER_V6: [[number[], number], string][] = [
  [v6('::/128'), tk('not an address anything answers on')],
  [v6('::1/128'), tk('this machine itself')],
  [v6('fe80::/10'), tk('a link-local address, where clouds keep their metadata service')],
  [v6('fd00:ec2::254/128'), tk('a cloud’s metadata service')],
  [v6('ff00::/8'), tk('a multicast address')],
  [v6('2001:db8::/32'), tk('an address kept for examples')],
  [v6('2001::/32'), tk('a tunnelled address (Teredo)')],
  // IPv4-compatible addresses (::a.b.c.d), long retired: nothing legitimate is there
  [v6('::/96'), tk('a retired kind of address')],
  // NAT64 for local use, whose IPv4 address sits wherever its prefix's length puts it: refused rather than guessed
  [v6('64:ff9b:1::/48'), tk('a translated address')],
]
const PRIVATE_V6: [number[], number][] = [v6('fc00::/7'), v6('fec0::/10')]
// IPv6 forms that carry an IPv4 address, judged by the IPv4 address inside: mapped (::ffff:a.b.c.d), NAT64
// (64:ff9b::a.b.c.d) and 6to4 (2002:aabb:ccdd::)
const MAPPED = v6('::ffff:0:0/96'), TRANSLATED = v6('::ffff:0:0:0/96'), NAT64 = v6('64:ff9b::/96'), SIX_TO_FOUR = v6('2002::/16')

/** What kind of address this is, and for one never sent to, why in words. */
export function classifyIP(ip: number[]): { kind: AddressClass; why?: string } {
  if (ip.length === 16) {
    if (inNetwork(ip, ...MAPPED) || inNetwork(ip, ...TRANSLATED) || inNetwork(ip, ...NAT64)) return classifyIP(ip.slice(12))
    if (inNetwork(ip, ...SIX_TO_FOUR)) return classifyIP(ip.slice(2, 6))
    for (const [[net, bits], why] of NEVER_V6) if (inNetwork(ip, net, bits)) return { kind: 'never', why }
    for (const [net, bits] of PRIVATE_V6) if (inNetwork(ip, net, bits)) return { kind: 'private' }
    return { kind: 'public' }
  }
  for (const [[net, bits], why] of NEVER_V4) if (inNetwork(ip, net, bits)) return { kind: 'never', why }
  for (const [net, bits] of PRIVATE_V4) if (inNetwork(ip, net, bits)) return { kind: 'private' }
  return { kind: 'public' }
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/

/** A host name as written (lower case, no trailing dot), or null when it isn't one a copy can be sent to. */
export function normalHostName(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, '')
  if (!h || h.length > 253) return null
  const labels = h.split('.')
  if (!labels.every((l) => LABEL.test(l))) return null
  // A last label that's all digits, or hex (010.0.0.1, 2130706433, 0x7f.0.0.1): no top-level domain is, and the
  // system's resolver reads those as an address (127.0.0.1)
  const last = labels[labels.length - 1]!
  if (!/[a-z]/.test(last) || /^0x[0-9a-f]*$/.test(last)) return null
  return h
}

/** What kind of name this is before it's resolved: one of Slandr's own, local-only, or one that has to be looked up. */
export function classifyName(name: string): { kind: AddressClass; why?: string } {
  if (name === 'localhost' || name.endsWith('.localhost')) return { kind: 'never', why: tk('this machine itself') }
  if (name.endsWith('.internal') && !name.endsWith('.internal.lan')) return { kind: 'never', why: tk('a name only Docker or a cloud answers, for the machine itself or its metadata service') }
  if (COMPOSE_SERVICE_NAMES.includes(name)) return { kind: 'never', why: tk('one of Slandr’s own services on this machine') }
  if (!name.includes('.') || PRIVATE_SUFFIXES.some((s) => name.endsWith(s))) return { kind: 'private' }
  return { kind: 'public' }
}

/** Words for a private address refused because the switch is off. */
export const PRIVATE_REFUSED = (host: string, ip?: string, t: Translate = inEnglish) => (ip && ip !== host
  ? t('{{host}} is at {{ip}}, a private address. If it’s on your own network, turn on “This address is on my own network”.', { host, ip })
  : t('{{host}} is a private address. If it’s on your own network, turn on “This address is on my own network”.', { host }))

/**
 * Judge a host as written (a name or a literal address), before anything is resolved: whether a copy may go there
 * with the switch as it is. A name that may go still has to resolve to an address that may (the backup service's
 * check when it connects).
 */
export function judgeHost(host: string, onMyNetwork: boolean, t: Translate = inEnglish): { ok: true; ip: number[] | null; name: string } | { ok: false; message: string } {
  const literal = parseIP(host)
  if (literal) {
    const shown = host.replace(/^\[|\]$/g, '')
    const c = classifyIP(literal)
    if (c.kind === 'never') return { ok: false, message: t('{{host}} is {{why}}, which copies are never sent to.', { host: shown, why: t(c.why!) }) }
    if (c.kind === 'private' && !onMyNetwork) return { ok: false, message: PRIVATE_REFUSED(shown, undefined, t) }
    return { ok: true, ip: literal, name: shown }
  }
  const name = normalHostName(host)
  if (!name) return { ok: false, message: t('“{{host}}” isn’t an address a copy can be sent to.', { host }) }
  const c = classifyName(name)
  if (c.kind === 'never') return { ok: false, message: t('{{host}} is {{why}}, which copies are never sent to.', { host: name, why: t(c.why!) }) }
  if (c.kind === 'private' && !onMyNetwork) return { ok: false, message: PRIVATE_REFUSED(name, undefined, t) }
  return { ok: true, ip: null, name }
}

/**
 * Judge an address a name resolved to (the backup service, as it connects): never, private without the switch, or one
 * of the networks the service is on itself (`own`: its Compose network, where the server, Postgres and Redis are, and
 * the machine's address on it), which no switch opens.
 */
export function judgeResolved(name: string, ip: number[], shown: string, onMyNetwork: boolean, own: [number[], number][] = [], t: Translate = inEnglish): string | null {
  const c = classifyIP(ip)
  const same = shown === name
  if (c.kind === 'never') {
    const why = t(c.why!)
    return same ? t('{{host}} is {{why}}, which copies are never sent to.', { host: name, why })
      : t('{{host}} is at {{ip}}, and that is {{why}}, which copies are never sent to.', { host: name, ip: shown, why })
  }
  const mine = ip.length === 16 && (inNetwork(ip, ...MAPPED) || inNetwork(ip, ...TRANSLATED) || inNetwork(ip, ...NAT64)) ? ip.slice(12) : ip
  if (own.some(([net, bits]) => inNetwork(mine, net, bits))) {
    return same ? t('{{host}} is on the backup service’s own network (this machine and Slandr’s other services), which copies are never sent to.', { host: name })
      : t('{{host}} is at {{ip}}, and that is on the backup service’s own network (this machine and Slandr’s other services), which copies are never sent to.', { host: name, ip: shown })
  }
  if (c.kind === 'private' && !onMyNetwork) return PRIVATE_REFUSED(name, shown, t)
  return null
}

/**
 * A bucket's address as the page sends it ("https://s3.us-west-004.backblazeb2.com"): https only (the secret key's
 * signatures and the copies go over it), no user or password in it, nothing after the host but a port. Returns the
 * host as written (an IPv6 address without its brackets) and the port.
 */
export function parseBucketAddress(endpoint: string, t: Translate = inEnglish): { ok: true; origin: string; host: string; port: number } | { ok: false; message: string } {
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    return { ok: false, message: t('Enter the bucket’s address as your provider gives it, starting https://') }
  }
  if (url.protocol !== 'https:') return { ok: false, message: t('The bucket’s address must start https://: the copies and the key’s signatures go over it.') }
  if (url.username || url.password) return { ok: false, message: t('Leave the key out of the address: it has its own fields.') }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return { ok: false, message: t('Just the address, without a path: the bucket and the folder in it have their own fields.') }
  const port = url.port ? Number(url.port) : 443
  // A trailing dot is the same host: left off, so the address saved is the one shown and judged
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const shown = host.includes(':') ? `[${host}]` : host
  return { ok: true, origin: `https://${shown}${url.port ? `:${url.port}` : ''}`, host, port }
}

/** "Backblaze B2" for s3.us-west-004.backblazeb2.com: the page's name for where copies go, or the host itself. */
export function providerName(host: string) {
  const known: [RegExp, string][] = [
    [/(^|\.)backblazeb2\.com$/, 'Backblaze B2'], // i18n-english: a provider's own name
    [/(^|\.)r2\.cloudflarestorage\.com$/, 'Cloudflare R2'], // i18n-english: a provider's own name
    [/(^|\.)amazonaws\.com$/, 'Amazon S3'], // i18n-english: a provider's own name
    [/(^|\.)wasabisys\.com$/, 'Wasabi'], // i18n-english: a provider's own name
    [/(^|\.)digitaloceanspaces\.com$/, 'DigitalOcean Spaces'], // i18n-english: a provider's own name
    [/(^|\.)linodeobjects\.com$/, 'Akamai Object Storage'], // i18n-english: a provider's own name
    [/(^|\.)your-objectstorage\.com$/, 'Hetzner Object Storage'], // i18n-english: a provider's own name
    [/(^|\.)scw\.cloud$/, 'Scaleway'], // i18n-english: a provider's own name
    [/(^|\.)storjshare\.io$/, 'Storj'], // i18n-english: a provider's own name
    [/(^|\.)idrivee2-\d+\.com$/, 'IDrive e2'], // i18n-english: a provider's own name
  ]
  return known.find(([re]) => re.test(host.toLowerCase()))?.[1] ?? host
}
