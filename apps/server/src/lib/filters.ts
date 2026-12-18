import type { FastifyInstance } from 'fastify'
import { and, asc, eq, isNull, or } from 'drizzle-orm'
import {
  compileFilter, filterHit, filterSteps, filterTextLength, hostIsSite, inviteIn, linkRulesOf, linksInText, normalizeSite, readFilter,
  type CompiledFilter, type FilterAction, type FilterView, type LinkRules, type LinkWhy, type SafetyRules,
} from '@slandr/shared'
import { filters, invites, type getDb } from '../db/index.js'
import { config } from '../config.js'
import { heavyTurn } from './heavyTurns.js'
import { roleIdsOf } from './overrides.js'
import { isScamSite } from './scamSites.js'

// Filters and link rules (0.9.12): what a text meets, and what happens to
// it. One answer comes back for the whole of what was written: the
// strictest of everything that caught it.

type Db = ReturnType<typeof getDb>
type FilterRow = typeof filters.$inferSelect

/** What caught a text, and what the filter or rule says to do about it. */
export interface Verdict {
  action: FilterAction
  by: 'filter' | 'links'
  filterId: string | null
  /** The filter's name; for a link rule, what it is about */
  name: string
  /** One of the instance's filters: its words aren't shown to anyone in a server */
  instance: boolean
  /** The filter's word, and how it was written (null when a dressed-up spelling gave it away) */
  word: string | null
  hit: string | null
  why?: LinkWhy
  link?: string
  timeoutMinutes: number
  /** Also report it, when it's refused */
  report: boolean
}

// How strict each answer is, when more than one filter catches a text.
const STRICT: Record<FilterAction, number> = { report: 1, hold: 2, refuse: 3, timeout: 4 }

// A filter's words made ready, kept while the filter stays as it is. Not past this many bytes altogether (as it reckons
// them, about half what they hold: room for a whole server's largest filters and the instance's, about 130 MB in memory): a
// filter made ready again takes tens of milliseconds, and memory held by filters nobody is posting under is held for nothing.
const READY_BYTES_MOST = 64 * 1024 * 1024
const ready = new Map<string, { at: number; compiled: CompiledFilter }>()
let readyBytes = 0
function compiledOf(f: FilterRow) {
  const at = f.updatedAt.getTime()
  const kept = ready.get(f.id)
  if (kept?.at === at) return kept.compiled
  const compiled = compileFilter(f)
  readyBytes += compiled.bytes - (kept?.compiled.bytes ?? 0)
  // Oldest first (a Map keeps its order, and a filter made ready again goes to the end)
  ready.delete(f.id)
  ready.set(f.id, { at, compiled })
  for (const [id, old] of ready) {
    if (ready.size <= 2000 && readyBytes <= READY_BYTES_MOST) break
    if (id === f.id) continue
    ready.delete(id)
    readyBytes -= old.compiled.bytes
  }
  return compiled
}

// A message read against a server's many long filters takes a while, the longer the larger they are (0.10.0, S9). The
// reading goes on, and everyone else's requests are answered between two pieces of it.
const BREATHE_AFTER_MS = 15
function breather(ms = BREATHE_AFTER_MS, rest = 0) {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < ms) return
    await new Promise((go) => (rest ? setTimeout(go, rest) : setImmediate(go)))
    since = performance.now()
  }
}

// Sharing the time out isn't enough: a reading can take seconds and one account may start two a second, so work could
// arrive faster than it's done (0.10.0, S9). So a heavy reading takes a turn. Heavy is reckoned from what's being read,
// never by trying it: a filter's steps × the characters it reads, about 0.13 ns each here, so this is about 13 ms: past
// what a filter list of everyday size costs on a full message. A filter that isn't ready costs about as much to compile
// as reading this many characters, which is why it counts: a short message under large filters that keep being
// dropped from `ready` costs what a long one does, and takes its turn like one.
const HEAVY_WORK = 100_000_000
const MAKING_READY_CHARS = 1500
// A heavy reading breathes sooner and rests as long as it read: one request is many trips to the database, and each
// trip would otherwise wait out a piece of it
const HEAVY_BREATHE_AFTER_MS = 6

// Steps stay known when a filter leaves `ready`: that's when they're needed
const sizes = new Map<string, { at: number; steps: number }>()
function stepsOf(f: FilterRow) {
  const at = f.updatedAt.getTime()
  const kept = sizes.get(f.id)
  if (kept?.at === at) return kept.steps
  const steps = filterSteps(f)
  if (sizes.size >= 20_000) sizes.clear()
  sizes.set(f.id, { at, steps })
  return steps
}

function workOf(rows: FilterRow[], texts: string[]) {
  const chars = texts.reduce((all, t) => all + filterTextLength(t), 0)
  return rows.reduce((all, f) => all + stepsOf(f) * (chars + (ready.get(f.id)?.at === f.updatedAt.getTime() ? 0 : MAKING_READY_CHARS)), 0)
}

/** A server's filters and the instance's (serverId null: the instance's alone), oldest first, the server's own before the instance's. */
export async function filtersFor(db: Db, serverId: string | null): Promise<FilterRow[]> {
  const rows = await db.select().from(filters)
    .where(serverId ? or(eq(filters.serverId, serverId), isNull(filters.serverId)) : isNull(filters.serverId))
    .orderBy(asc(filters.createdAt))
  return [...rows.filter((f) => f.serverId), ...rows.filter((f) => !f.serverId)]
}

export function filterView(f: FilterRow, opts: { hideWords?: boolean } = {}): FilterView {
  return {
    id: f.id, name: f.name, instance: !f.serverId, words: opts.hideWords ? [] : f.words, wordCount: f.words.length,
    allowed: opts.hideWords ? [] : f.allowed, loose: f.loose, action: f.action, timeoutMinutes: f.timeoutMinutes, report: f.report,
    scope: f.scope, channelIds: f.channelIds, exemptRoleIds: f.exemptRoleIds, preset: f.preset,
  }
}

/** Whether a filter reads this place: a channel by its scope; names and profiles (no channel) only when it reads every channel. */
function reads(f: FilterRow, channelId: string | null) {
  if (f.scope === 'all' || !f.serverId) return true
  if (!channelId) return false
  return f.scope === 'only' ? f.channelIds.includes(channelId) : !f.channelIds.includes(channelId)
}

/** The instance's own host, which no link rule stops: links to messages and to this server's invites. */
function ownHost() {
  try { return new URL(config.CLIENT_URL).hostname.toLowerCase() } catch { return 'localhost' }
}

/**
 * What the link rules say of a text, or null. A known scam site is refused
 * and reported whatever the server chose and whoever wrote it; the other
 * rules skip the roles the server named.
 */
async function judgeLinks(db: Db, p: { serverId: string; channelId: string | null; rules: LinkRules; text: string; skipped: () => Promise<boolean> }): Promise<Verdict | null> {
  const { rules } = p
  if (!rules.invites && !rules.scam && rules.sites === 'any' && !rules.noLinkChannelIds.length) return null
  const links = linksInText(p.text)
  if (!links.length) return null
  const say = (why: LinkWhy, link: string, over: Partial<Verdict> = {}): Verdict => ({
    action: rules.action, by: 'links', filterId: null, name: 'Links', instance: false, word: null, hit: link, why, link,
    timeoutMinutes: rules.timeoutMinutes, report: rules.report, ...over,
  })
  if (rules.scam) {
    for (const l of links) if (await isScamSite(db, l.host)) return say('scam', l.raw, { action: 'refuse', report: true })
  }
  if (await p.skipped()) return null
  if (p.channelId && rules.noLinkChannelIds.includes(p.channelId)) return say('channel', links[0].raw)
  const own = ownHost()
  if (rules.invites) {
    for (const l of links) {
      const invite = inviteIn(l)
      if (!invite) continue
      if (invite.kind === 'slandr' && l.host === own) {
        const [row] = await db.select({ serverId: invites.serverId }).from(invites).where(eq(invites.code, invite.code)).limit(1)
        // This server's own invite always passes; a code that leads nowhere is no invite.
        if (!row || row.serverId === p.serverId) continue
      }
      return say('invite', l.raw)
    }
  }
  if (rules.sites !== 'any') {
    const sites = rules.siteList.map(normalizeSite).filter((s): s is string => !!s)
    for (const l of links) {
      if (l.host === own) continue
      const host = l.host.replace(/^www\./, '')
      const listed = sites.some((s) => hostIsSite(host, s))
      if (rules.sites === 'only' ? !listed : listed) return say('site', l.raw)
    }
  }
  return null
}

/**
 * What the filters and the link rules make of something written in a
 * server: its texts together (a message with its title, a poll's question
 * and answers), in a channel or in none (a nickname, a sound's name). The
 * strictest answer of everything that caught it, or null.
 */
export async function judge(fastify: FastifyInstance, p: {
  serverId: string
  channelId: string | null
  userId: string
  texts: (string | null | undefined)[]
  /** The server's link rules, when links count here: messages and posts, not names */
  rules?: SafetyRules | null
}): Promise<Verdict | null> {
  const texts = p.texts.filter((t): t is string => !!t && !!t.trim())
  if (!texts.length) return null
  const db = fastify.db
  let roles: Set<string> | null = null
  const holds = async (ids: string[]) => {
    if (!ids.length) return false
    roles ??= await roleIdsOf(db, p.userId, p.serverId)
    return ids.some((id) => roles!.has(id))
  }
  let worst: Verdict | null = null
  const consider = (v: Verdict | null) => { if (v && (!worst || STRICT[v.action] > STRICT[worst.action])) worst = v }

  const rows = (await filtersFor(db, p.serverId)).filter((f) => f.words.length && reads(f, p.channelId))
  const heavy = rows.length > 0 && workOf(rows, texts) >= HEAVY_WORK
  const leave = heavy ? await heavyTurn(p.serverId) : null
  const breathe = heavy ? breather(HEAVY_BREATHE_AFTER_MS, HEAVY_BREATHE_AFTER_MS) : breather()
  try {
    for (const f of rows) {
      // No use matching against what couldn't change the answer.
      if (worst && STRICT[f.action] <= STRICT[(worst as Verdict).action]) continue
      const compiled = compiledOf(f)
      let hit: ReturnType<typeof filterHit> = null
      for (const t of texts) {
        const reading = readFilter(compiled, t)
        let step = reading.next()
        for (; !step.done; step = reading.next()) await breathe()
        hit = step.value
        if (hit) break
      }
      await breathe()
      if (!hit) continue
      if (await holds(f.exemptRoleIds)) continue
      consider({ action: f.action, by: 'filter', filterId: f.id, name: f.name, instance: !f.serverId, word: hit.word, hit: hit.text, timeoutMinutes: f.timeoutMinutes, report: f.report })
    }
  } finally {
    leave?.()
  }
  if (p.rules !== undefined) {
    const rules = linkRulesOf(p.rules)
    consider(await judgeLinks(db, { serverId: p.serverId, channelId: p.channelId, rules, text: texts.join('\n'), skipped: () => holds(rules.exemptRoleIds) }))
  }
  return worst
}

/** The instance's filters alone, for what belongs to no server: an account's name. */
export async function judgeForInstance(db: Db, texts: (string | null | undefined)[]): Promise<Verdict | null> {
  const said = texts.filter((t): t is string => !!t && !!t.trim())
  if (!said.length) return null
  const breathe = breather()
  for (const f of await filtersFor(db, null)) {
    if (!f.words.length) continue
    const compiled = compiledOf(f)
    for (const t of said) {
      const hit = filterHit(compiled, t)
      await breathe()
      if (hit) return { action: f.action, by: 'filter', filterId: f.id, name: f.name, instance: true, word: hit.word, hit: hit.text, timeoutMinutes: f.timeoutMinutes, report: f.report }
    }
  }
  return null
}

/** How many filters a server has of its own. */
export async function ownFilterCount(db: Db, serverId: string | null) {
  return (await db.select({ id: filters.id }).from(filters).where(serverId ? eq(filters.serverId, serverId) : isNull(filters.serverId))).length
}

export const filterOf = async (db: Db, id: string, serverId: string | null) =>
  (await db.select().from(filters).where(and(eq(filters.id, id), serverId ? eq(filters.serverId, serverId) : isNull(filters.serverId))).limit(1))[0] ?? null
