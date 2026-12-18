import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { config } from '../config.js'

/**
 * Whom the server believes X-Forwarded-For from (0.10.0, S123): TRUST_PROXY.
 *
 * - `true`: anyone, the leftmost entry taken (as before 0.10.0: lanes, CI, a from-source server reached only through a
 *   proxy of its own);
 * - unset or `false`: no one, every request is its connection's address;
 * - a list, spaces or commas between, of addresses, ranges (CIDR) and names (`web`, `localhost`): only the connection's
 *   own peer is judged (hop 0), and when it's named, the rightmost entry is the address (what the proxy saw: nginx
 *   sends one, `$remote_addr`). A name is looked up (A and AAAA, Docker's DNS, /etc/hosts) at start and again when a
 *   request with X-Forwarded-For comes from an address the set doesn't hold: the web container gets a new address
 *   whenever it's made again, and a set that lagged would count every visitor as nginx's one address. One lookup at a
 *   time, at most one started a second, each given 2 s, and a name's last addresses kept when its lookup fails.
 *
 * Better Auth stores a session's address from CLIENT_ADDRESS_HEADER only, which the first hook (app.ts) and the live
 * connection (socket/index.ts) always write with the address the server believes, over anything a client sent.
 *
 * (config.ts reads parseTrustProxy from here; nothing here reads config at load, only proxies() when first called.)
 */

/** The one header Better Auth reads a client's address from (lib/auth.ts): the server's answer, never a client's. */
export const CLIENT_ADDRESS_HEADER = 'x-slandr-client-ip'

export type TrustSpec =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'list'; addresses: string[]; ranges: { net: string; prefix: number; family: 4 | 6 }[]; names: string[] }

/** An address as it's compared: an IPv4-mapped IPv6 one (::ffff:a.b.c.d) as IPv4, no brackets, lower case. */
export function bareAddress(address: string | undefined): string | undefined {
  if (!address) return undefined
  const plain = address.trim().replace(/^\[|\]$/g, '').toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(plain)
  return mapped && isIP(mapped[1]) === 4 ? mapped[1] : plain
}

// A name as Docker, /etc/hosts and DNS have them: labels of letters, digits, '-' and '_', at least one letter somewhere
// (so `1.2.3` is a mistyped address, not a name)
const NAME = /^(?=.{1,253}$)(?=.*[a-z])[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/i

/** What TRUST_PROXY takes, said after a value it refuses (config.ts prints it as the server stops at start). */
export const TRUST_PROXY_TAKES = "It takes true (anyone), or the proxies' addresses, ranges or names, such as 127.0.0.1, 172.18.0.0/16 or web; unset believes no one."

/** TRUST_PROXY's value, or what's wrong with it (an entry that is none of an address, a range or a name, by itself). */
export function parseTrustProxy(value: string | undefined): TrustSpec | { error: string } {
  const text = (value ?? '').trim()
  if (text === 'true') return { kind: 'all' }
  // (before 0.10.0 anything but 'true' believed no one: the plain ways of saying no still do)
  if (text === '' || ['false', '0', 'off', 'no'].includes(text.toLowerCase())) return { kind: 'none' }
  // The other ways of saying yes are refused rather than guessed at: before 0.10.0 they meant no one, and taken as
  // names (`on`, `yes`) they'd mean no one silently; only `true` believes anyone
  if (['true', '1', 'yes', 'on'].includes(text.toLowerCase())) return { error: `TRUST_PROXY: "${text}" isn't one of its forms. ${TRUST_PROXY_TAKES}` }
  const spec: Extract<TrustSpec, { kind: 'list' }> = { kind: 'list', addresses: [], ranges: [], names: [] }
  for (const entry of text.split(/[\s,]+/).filter(Boolean)) {
    const slash = entry.indexOf('/')
    if (slash >= 0) {
      const net = bareAddress(entry.slice(0, slash))!
      const bits = entry.slice(slash + 1)
      const family = isIP(net)
      const prefix = /^\d{1,3}$/.test(bits) ? Number(bits) : NaN
      if (!family || !(prefix >= 0 && prefix <= (family === 4 ? 32 : 128))) return { error: `TRUST_PROXY: "${entry}" isn't an address, a range (CIDR) or a name. ${TRUST_PROXY_TAKES}` }
      spec.ranges.push({ net, prefix, family: family as 4 | 6 })
    } else if (isIP(bareAddress(entry)!)) spec.addresses.push(bareAddress(entry)!)
    else if (NAME.test(entry)) spec.names.push(entry.toLowerCase().replace(/\.$/, ''))
    else return { error: `TRUST_PROXY: "${entry}" isn't an address, a range (CIDR) or a name. ${TRUST_PROXY_TAKES}` }
  }
  return spec.addresses.length || spec.ranges.length || spec.names.length ? spec : { kind: 'none' }
}

type Found = { address: string; family: number }[]
type Lookup = (name: string) => Promise<Found>
// (a warning's words are cleaned before the log writes them, addresses cut to their /24: app.ts's logMethod; the named
// addresses go in the line's fields, which aren't, so the warning names them as the info line does)
type Log = { info(msg: string): void; warn(fieldsOrMsg: object | string, msg?: string): void }

export const LOOKUP_DEADLINE_MS = 2000
export const LOOKUP_EVERY_MS = 1000
const WARN_EVERY_MS = 60_000

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4')

/** A trust set for one TRUST_PROXY (unit tests give their own lookup and clock). */
export function createTrust(spec: TrustSpec, opts: { lookup?: Lookup; now?: () => number; log?: Log } = {}) {
  const lookup: Lookup = opts.lookup ?? ((name) => dnsLookup(name, { all: true }))
  const now = opts.now ?? Date.now
  let log = opts.log
  const fixed = new BlockList()
  if (spec.kind === 'list') {
    for (const a of spec.addresses) fixed.addAddress(a, family(a))
    for (const r of spec.ranges) fixed.addSubnet(r.net, r.prefix, r.family === 6 ? 'ipv6' : 'ipv4')
  }
  const names = spec.kind === 'list' ? spec.names : []
  // Each name's last addresses found (kept when a lookup fails or finds nothing), and those of them all
  const byName = new Map<string, string[]>()
  let found = new BlockList()
  let refreshing: Promise<void> | null = null
  // Lookups the deadline gave up on that haven't answered yet: none other is started while one waits, so a resolver
  // that hangs holds one of the machine's few lookup threads per name, never more (as lib/outgoing.ts's lookupBy caps its own)
  let stillWaiting = 0
  let lastStarted = -Infinity
  let lastWarned = -Infinity
  let warnedUnset = false
  const lastMissing = new Map<string, number>()
  let lookups = 0

  const matches = (address: string | undefined) => {
    const bare = bareAddress(address)
    if (!bare || !isIP(bare)) return false
    return fixed.check(bare, family(bare)) || found.check(bare, family(bare))
  }

  async function lookUp(name: string): Promise<string[] | null> {
    stillWaiting++
    lookups++
    const work = lookup(name).then((all) => all.map((a) => bareAddress(a.address)!).filter((a) => isIP(a)), () => null).finally(() => { stillWaiting-- })
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([work, new Promise<null>((done) => { timer = setTimeout(() => done(null), LOOKUP_DEADLINE_MS) })])
    } finally { clearTimeout(timer) }
  }

  const said = (addresses: string[] | undefined) => (addresses?.length ? addresses.join(', ') : 'not found')

  async function lookAll() {
    const answers = await Promise.all(names.map(lookUp))
    const next = new BlockList()
    names.forEach((name, i) => {
      const before = byName.get(name)
      const got = answers[i]?.length ? [...new Set(answers[i])].sort() : null
      if (got && got.join() !== before?.join()) {
        byName.set(name, got)
        log?.info(`TRUST_PROXY: X-Forwarded-For is believed from ${name} (${got.join(', ')})${before ? `, before ${before.join(', ')}` : ''}`)
      } else if (!got && !before && now() - (lastMissing.get(name) ?? -Infinity) >= WARN_EVERY_MS) {
        lastMissing.set(name, now())
        log?.warn(`TRUST_PROXY: ${name} isn't found yet; X-Forwarded-For from it is believed once it is (looked up again when one comes from an address not named)`)
      }
      for (const a of byName.get(name) ?? []) next.addAddress(a, family(a))
    })
    found = next
  }

  /** Look the names up again, unless a lookup is under way (then its answer), one was started under a second ago, or one still hangs. */
  function refresh(): Promise<void> {
    if (!names.length) return Promise.resolve()
    if (refreshing) return refreshing
    if (now() - lastStarted < LOOKUP_EVERY_MS || stillWaiting > 0) return Promise.resolve()
    lastStarted = now()
    refreshing = lookAll().finally(() => { refreshing = null })
    return refreshing
  }

  return {
    spec,
    /** Whether hop `hop`'s address is believed (Fastify's trustProxy function: only the connection's own peer). */
    trusts: (address: string | undefined, hop = 0) => spec.kind === 'all' || (spec.kind === 'list' && hop === 0 && matches(address)),
    /**
     * Before a request (or a live connection) is judged: when it carries X-Forwarded-For from a peer the set doesn't
     * hold, the names are looked up again first (one lookup shared by all who wait, 2 s at most). Without the header
     * the answer is the peer either way, so nothing is looked up.
     */
    async ensure(peer: string | undefined, forwarded: unknown): Promise<void> {
      // Unset, and a proxy in front sends X-Forwarded-For: every visitor counts as the proxy and every session keeps its
      // address. Said once (a server from source behind nginx or Caddy whose operator never set it; S2 of L's read)
      if (spec.kind === 'none' && forwarded && !warnedUnset) {
        warnedUnset = true
        log?.warn("TRUST_PROXY isn't set, and a request came with X-Forwarded-For: it's ignored, so behind a proxy every visitor counts as the proxy's address, and sessions and ban evasion keep that address. Behind a proxy of your own, set TRUST_PROXY to its address (127.0.0.1 when it's on this machine) and restart. Said once.")
      }
      if (spec.kind !== 'list' || !forwarded || matches(peer)) return
      if (names.length) await refresh()
      if (!matches(peer) && now() - lastWarned >= WARN_EVERY_MS) {
        lastWarned = now()
        const named = [...spec.addresses, ...spec.ranges.map((r) => `${r.net}/${r.prefix}`), ...names.map((n) => `${n} (${said(byName.get(n))})`)].join(', ')
        log?.warn({ named }, "TRUST_PROXY: X-Forwarded-For came from an address it doesn't name, and was ignored (what it names is in this line's \"named\"). Only a program that goes to the server's port directly does this; if every visitor counts as one address, set TRUST_PROXY to the proxy in front.")
      }
    },
    refresh,
    /** The client's address for a live connection's handshake, as `request.ip` is for a request. */
    clientOf(peer: string, forwarded: string | string[] | undefined): string {
      const all = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      if (spec.kind === 'all') return all[0] || peer
      if (spec.kind === 'list' && matches(peer)) return all.at(-1) || peer
      return peer
    },
    useLog(next: Log) { log = next },
    /** For tests and the log: lookups started so far, and each name's addresses. */
    stats: () => ({ lookups, names: Object.fromEntries(byName) }),
  }
}

export type Trust = ReturnType<typeof createTrust>

let shared: Trust | undefined
/** The server's own set, from config.TRUST_PROXY (app.ts's first hook and the live connection's first step share it). */
export const proxies = (): Trust => (shared ??= createTrust(config.TRUST_PROXY))
