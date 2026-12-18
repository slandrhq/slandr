import type { FastifyInstance } from 'fastify'
import { eq, sql } from 'drizzle-orm'
import { FILLED_IN_LATER, hostIsSite, normalizeSite, tk, type ScamListView } from '@slandr/shared'
import { Refusal } from './i18n.js'
import { instanceSettings, scamSites, type getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { NotFetched, fetchPublic } from './outgoing.js'

// Known scam sites (0.9.12). Slandr ships no list. An instance Admin names
// a public one (one site to a line, a hosts file, or addresses), and the
// instance fetches it once a day into scam_sites. Servers choose whether
// their links are checked against it. The Admin's own additions and the
// sites never to block ride along in the setting.

type Db = ReturnType<typeof getDb>
type Kept = { enabled?: boolean; url?: string; count?: number; fetchedAt?: string | null; error?: string | null; own?: string[]; never?: string[] }

const MAX_BYTES = 30 * 1024 * 1024
const MAX_SITES = 1_000_000
const DAY = 24 * 60 * 60 * 1000

// The fetched list in memory, read again when it's fetched anew (or by another process: the stamp says so).
let loaded: { stamp: string; hosts: Set<string> } | null = null
let kept: { at: number; value: Kept } | null = null

async function settingOf(db: Db): Promise<Kept> {
  if (kept && Date.now() - kept.at < 5000) return kept.value
  const value = (await getInstanceSettings(db)).scamList ?? {}
  kept = { at: Date.now(), value }
  return value
}

async function hostsOf(db: Db, stamp: string) {
  if (loaded?.stamp === stamp) return loaded.hosts
  const rows = await db.select({ host: scamSites.host }).from(scamSites)
  loaded = { stamp, hosts: new Set(rows.map((r) => r.host)) }
  return loaded.hosts
}

/** Whether a link's host is a known scam site here: on the fetched list or added by the instance, itself or a name it sits under, and not one the instance never blocks. */
export async function isScamSite(db: Db, host: string) {
  const s = await settingOf(db)
  if (!s.enabled) return false
  const name = host.toLowerCase().replace(/^www\./, '')
  if ((s.never ?? []).some((n) => hostIsSite(name, n))) return false
  if ((s.own ?? []).some((n) => hostIsSite(name, n))) return true
  const hosts = await hostsOf(db, s.fetchedAt ?? '')
  const parts = name.split('.')
  for (let i = 0; i < parts.length - 1; i++) if (hosts.has(parts.slice(i).join('.'))) return true
  return false
}

export async function scamListView(db: Db): Promise<ScamListView> {
  kept = null
  const s = await settingOf(db)
  return { enabled: !!s.enabled, url: s.url ?? '', count: s.count ?? 0, fetchedAt: s.fetchedAt ?? null, error: s.error ?? null, own: s.own ?? [], never: s.never ?? [] }
}

/** What a server's Links page says of the list: how many sites and when fetched; null when the instance keeps none. */
export async function scamListFor(db: Db) {
  const s = await settingOf(db)
  if (!s.enabled) return null
  return { count: (s.count ?? 0) + (s.own?.length ?? 0), fetchedAt: s.fetchedAt ?? null }
}

export async function saveScamList(db: Db, change: Partial<Kept>) {
  const now = { ...(await getInstanceSettings(db)).scamList, ...change }
  await db.update(instanceSettings).set({ scamList: now }).where(eq(instanceSettings.id, 1))
  kept = null
  return now
}

/** The sites in a list's text: one to a line, with or without an address around it, hosts-file lines too; # starts a comment. */
export function sitesIn(text: string) {
  const out = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/[#!].*$/, '').trim()
    if (!line) continue
    // hosts file: "0.0.0.0 name" or "127.0.0.1 name"
    const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(\S+)/.exec(line)
    if (hosts) line = hosts[1]
    // an adblock line: ||name^
    line = line.replace(/^\|\|/, '').replace(/\^.*$/, '').replace(/^["',\s]+|["',\s]+$/g, '')
    const site = normalizeSite(line.split(/\s+/)[0])
    if (site && site !== 'localhost') out.add(site)
    if (out.size >= MAX_SITES) break
  }
  return out
}

/** Why a list couldn't be fetched, in the Safety page's words. */
const NOT_FETCHED: Record<NotFetched['why'], string> = {
  scheme: tk('That address isn’t on the open internet.'),
  private: tk('That address isn’t on the open internet.'),
  name: tk('The list couldn’t be fetched.'),
  connect: tk('The list couldn’t be fetched.'),
  hops: tk('The address redirects too many times.'),
  size: tk('The list is larger than 30 MB.'),
  timeout: tk('The list’s site didn’t answer in a minute.'),
}

/** Fetch the named list now and keep its sites. Returns how many, or throws with why not (a Refusal: kept in English, said in the asker's language). */
export async function fetchScamList(fastify: FastifyInstance) {
  const db = fastify.db
  const s = (await getInstanceSettings(db)).scamList ?? {}
  if (!s.url) throw new Refusal(tk('Name a list first: an https:// address.'))
  let text: string
  try {
    // From the open internet only (0.10.0, S103): the address connected to is the one checked, and each redirect on
    // the way is checked the same way before it's followed (lib/outgoing.ts)
    const got = await fetchPublic(s.url, { max: MAX_BYTES, timeoutMs: 60_000, accept: 'text/plain, */*', httpsOnly: true })
    if (got.status < 200 || got.status >= 300) throw new Refusal(tk('The list’s site answered {{status}}.', FILLED_IN_LATER), { status: got.status })
    text = got.body.toString('utf8')
  } catch (err) {
    const refusal = err instanceof Refusal ? err
      : err instanceof NotFetched ? new Refusal(NOT_FETCHED[err.why])
        : err instanceof Error ? null : new Refusal(tk('The list couldn’t be fetched.'))
    // (kept as English: the Safety page shows what it was told)
    await saveScamList(db, { error: refusal?.message ?? (err as Error).message })
    throw refusal ? new Refusal(refusal.phrase, refusal.values, { cause: err }) : err
  }
  const sites = [...sitesIn(text)]
  if (!sites.length) {
    const refusal = new Refusal(tk('No sites were found in that file. A list has one site to a line.'))
    await saveScamList(db, { error: refusal.message })
    throw refusal
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`truncate table scam_sites`)
    for (let i = 0; i < sites.length; i += 5000) await tx.insert(scamSites).values(sites.slice(i, i + 5000).map((host) => ({ host }))).onConflictDoNothing()
  })
  await saveScamList(db, { count: sites.length, fetchedAt: new Date().toISOString(), error: null })
  loaded = null
  return sites.length
}

/** Hourly: the list is fetched again once it is a day old. A failure keeps yesterday's list and says so in Instance admin. */
export async function sweepScamList(fastify: FastifyInstance) {
  const s = (await getInstanceSettings(fastify.db)).scamList ?? {}
  if (!s.enabled || !s.url) return
  if (s.fetchedAt && Date.now() - Date.parse(s.fetchedAt) < DAY) return
  await fetchScamList(fastify).catch((err) => fastify.log.warn({ err: err instanceof Error ? err.message : err }, 'fetching the scam sites list failed'))
}
