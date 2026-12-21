import { z } from 'zod'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'
import { WordMatcher, type Step } from './wordMatcher.js'

// Keeping servers safe, the second round (0.9.12): filters as named sets of
// words with one answer each, link rules, and the numbers the spam limits
// and a raid are judged by. The matching lives here so the app's "Try a
// message" box and the server give the same answer.

export const FILTER_ACTIONS = ['refuse', 'timeout', 'hold', 'report'] as const
export type FilterAction = (typeof FILTER_ACTIONS)[number]

/** How each answer reads on a filter's row (phrases for the catalog, translated where drawn). */
export const FILTER_ACTION_LABELS: Record<FilterAction, string> = {
  refuse: tk('Refuses'),
  timeout: tk('Refuses, timeout'),
  hold: tk('Holds for a moderator'),
  report: tk('Lets through, reports'),
}

export const FILTERS_MAX = 25
export const FILTER_WORDS_MAX = 1000
export const FILTER_ALLOWED_MAX = 200
// What the matching reads is the words once normalized, and one character can become eighteen (ﷺ). Most characters a word
// or phrase reads as, and most a filter's words read as together: this, not the two above, is what sets a filter's cost.
export const FILTER_READS_MAX = 120
export const FILTER_STEPS_MAX = 40_000
export const FILTER_SCOPES = ['all', 'only', 'except'] as const
export type FilterScope = (typeof FILTER_SCOPES)[number]

/** A word as it's kept to be read: one form of each character, small letters. */
const wordText = (text: string) => text.normalize('NFKC').toLowerCase()
const readsShort = (w: string) => wordText(w).trim().length <= FILTER_READS_MAX

// A word or phrase, with an optional * at the end of a word for any ending.
const WORD = /^[^*\s]+\*?(?:\s+[^*\s]+\*?)*$/
export const FilterWordSchema = z.string().trim().min(1, tk('Add a word or phrase')).max(100).regex(WORD, tk('A * only at the end of a word'))
  .refine(readsShort, tk('That’s too long once its special characters are written out'))

const ids = (max: number) => z.array(z.string().uuid()).max(max).default([])
const minutes = z.number().int().min(1).max(10080)

export const FilterSchema = z.object({
  name: z.string().trim().min(1, tk('Give the filter a name')).max(40),
  words: z.array(FilterWordSchema).max(FILTER_WORDS_MAX, tk('A filter holds {{max}} words at most.', FILLED_IN_LATER))
    .refine((words) => words.reduce((n, w) => n + wordText(w).length, 0) <= FILTER_STEPS_MAX, tk('Those words are too long together: split them into two filters')).default([]),
  // Phrases that hold a filtered word and are fine
  allowed: z.array(z.string().trim().min(1).max(100).refine(readsShort, tk('That’s too long once its special characters are written out'))).max(FILTER_ALLOWED_MAX).default([]),
  // Dressed-up spellings too: spaced letters, numbers for letters, look-alike letters, letters held down
  loose: z.boolean().default(true),
  action: z.enum(FILTER_ACTIONS).default('refuse'),
  timeoutMinutes: minutes.default(10),
  // Also report it, when it's refused
  report: z.boolean().default(false),
  scope: z.enum(FILTER_SCOPES).default('all'),
  channelIds: ids(200),
  exemptRoleIds: ids(50),
})
export type FilterInput = z.input<typeof FilterSchema>

/** A filter as its editors see it. An instance's filter seen from a server comes without its words. */
export interface FilterView {
  id: string
  name: string
  /** Kept by the instance, for every server */
  instance: boolean
  words: string[]
  wordCount: number
  allowed: string[]
  loose: boolean
  action: FilterAction
  timeoutMinutes: number
  report: boolean
  scope: FilterScope
  channelIds: string[]
  exemptRoleIds: string[]
  /** The ready-made list it started from, if any */
  preset: string | null
}

// ------------------------------------------------------------------ matching
const L = '\\p{L}\\p{N}'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Letters from other alphabets that are drawn like Latin ones. A filter's own words go through the same table, so a
// word written in Cyrillic still meets itself.
const LOOKALIKES: Record<string, string> = {
  а: 'a', в: 'b', с: 'c', е: 'e', н: 'h', і: 'i', ј: 'j', к: 'k', м: 'm', о: 'o', р: 'p', ѕ: 's', т: 't', у: 'y', х: 'x', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ɑ: 'a', ɡ: 'g', ı: 'i', ʟ: 'l', ǀ: 'l',
}
// What stands in for a letter: fr33, n1tro, $cam.
const STAND_INS: Record<string, string> = { a: 'a4@', b: 'b8', e: 'e3', g: 'g9', i: 'i1!|', l: 'l1|', o: 'o0', s: 's5$', t: 't7+', z: 'z2' }
const APART = ' ._\\-*·'

// What stands for a character that wasn't written out: no letter and no digit, so the words beside it stay whole
const UNREAD = '\uFFFD'
// Most characters that grow become two or three (ﬁ, …, ㏊): those are always written out
const GROWS_ALWAYS = 2
const growth = (c: string) => (c < '\x80' ? 0 : wordText(c).length - c.length)

/**
 * A text as the strict matching reads it: one form of each character, small letters, and at most about three times as
 * long as it was. A few characters become many (ﷺ eighteen), so a message of them would be read as 72,000 characters:
 * those share what's left of three times the text, and past that one stands unread. What that can hide is a word spelled
 * with one of them, in a text already three times its length.
 */
function strictText(text: string) {
  const all = wordText(text)
  if (all.length <= text.length * 3) return all
  let room = text.length * 2
  for (const c of text) {
    const grows = growth(c)
    if (grows <= GROWS_ALWAYS) room -= grows
  }
  // (A short text gets room for a whole word: ﷺ alone must be read as what it says)
  room = Math.max(room, FILTER_READS_MAX * 2)
  return wordText(text.replace(/[^\0-\x7f]/gu, (c) => {
    const grows = growth(c)
    if (grows <= GROWS_ALWAYS) return c
    if (grows > room) return UNREAD
    room -= grows
    return c
  }))
}

/** How many characters a text is read as, for reckoning what reading it costs. */
export const filterTextLength = (text: string) => strictText(text).length

/** The text as the loose matching reads it: marks off, look-alikes as Latin letters, and letters spelled apart joined up. */
export function looseText(text: string) {
  // (Together again once the marks are off: a Hangul syllable taken apart would be three letters read for one)
  let t = wordText(text).normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
  t = t.replace(/[\u0080-\uffff]/g, (c) => LOOKALIKES[c] ?? c)
  // f r e e, f.r.e.e: three or more single characters with one mark between each
  const apart = new RegExp(`(?<![${L}])(?:[${L}@$!][${APART}]){2,}[${L}@$!](?![${L}])`, 'gu')
  return t.replace(apart, (m) => m.replace(new RegExp(`[${APART}]`, 'g'), ''))
}

function strictSource(pattern: string) {
  return wordText(pattern).trim().split(/\s+/).map((w) => {
    const star = w.endsWith('*')
    return esc(star ? w.slice(0, -1) : w) + (star ? `[${L}]*` : '')
  }).join('\\s+')
}

/** A word as the strict matching reads it, a chain of steps (wordMatcher.ts): each character itself, white space between words. */
function strictSteps(pattern: string) {
  const steps: Step[] = []
  const words = wordText(pattern).trim().split(/\s+/)
  words.forEach((w, at) => {
    const star = w.endsWith('*')
    for (const c of star ? w.slice(0, -1) : w) steps.push({ reads: c, repeats: false, optional: false })
    if (star) steps.push({ any: 'word', repeats: true, optional: true })
    if (at < words.length - 1) steps.push({ any: 'space', repeats: true, optional: false })
  })
  return steps
}

/** A word as the loose matching reads it, a chain of steps (wordMatcher.ts). Nothing left of it reads nothing. */
function looseSteps(pattern: string) {
  const steps: Step[] = []
  const words = looseText(pattern).trim().split(/\s+/).filter((w) => w && w !== '*')
  words.forEach((w, at) => {
    const star = w.endsWith('*')
    const chars = [...(star ? w.slice(0, -1) : w)]
    for (let i = 0; i < chars.length;) {
      // A letter written twice asks for two or more; once, for one or more. Counting keeps a run of the same letter
      // to one way of reading it. Anything else (a digit, a mark) stands for itself, as many times as it's written.
      let n = 1
      while (chars[i + n] === chars[i]) n++
      const c = chars[i]
      const letter = /\p{L}/u.test(c)
      for (let k = 1; k <= n; k++) steps.push({ reads: STAND_INS[c] ?? c, repeats: letter && k === n, optional: false })
      i += n
    }
    if (star) steps.push({ any: 'word', repeats: true, optional: true })
    if (at < words.length - 1) steps.push({ any: 'space', repeats: true, optional: true })
  })
  return steps
}

const bounded = (sources: string[]) => new RegExp(`(?<![${L}])(?:${sources.join('|')})(?![${L}])`, 'iu')

/** A filter's words made ready to match with. */
export interface CompiledFilter {
  words: string[]
  loose: boolean
  strict: WordMatcher | null
  dressed: WordMatcher | null
  // The allowed phrases, and the same read backwards: an end found, and from there how far back the phrase began
  allowed: { ahead: WordMatcher; back: WordMatcher } | null
  /** About what this keeps in memory, in bytes, for whoever keeps many. */
  bytes: number
}

export function compileFilter(f: { words: string[]; allowed?: string[]; loose: boolean }): CompiledFilter {
  const words = f.words.filter((w) => w.trim())
  const allowed = (f.allowed ?? []).filter((w) => w.trim())
  // Saved before these limits, a word can read longer than they allow. It's still caught as written, by the characters
  // it starts with, and only there; past the filter's total, a word isn't read for dressed-up spellings. An allowed
  // phrase over the limit isn't read: what it would have let through is caught.
  let room = FILTER_STEPS_MAX
  const dressed = f.loose ? words.flatMap((word) => {
    const steps = looseSteps(word)
    if (!steps.length || steps.length > FILTER_READS_MAX || steps.length > room) return []
    room -= steps.length
    return [{ word, steps }]
  }) : []
  const plain = words.map((word) => {
    const steps = strictSteps(word)
    return steps.length > FILTER_READS_MAX ? { word, steps: steps.slice(0, FILTER_READS_MAX), open: true } : { word, steps }
  })
  const phrases = allowed.map((word) => ({ word, steps: strictSteps(word) })).filter((p) => p.steps.length <= FILTER_READS_MAX)
  const compiled = {
    words, loose: f.loose,
    strict: words.length ? new WordMatcher(plain) : null,
    dressed: dressed.length ? new WordMatcher(dressed) : null,
    allowed: phrases.length ? {
      ahead: new WordMatcher(phrases),
      back: new WordMatcher(phrases.map((p) => ({ word: p.word, steps: [...p.steps].reverse() }))),
    } : null,
  }
  return { ...compiled, bytes: (compiled.strict?.bytes ?? 0) + (compiled.dressed?.bytes ?? 0) + (compiled.allowed ? compiled.allowed.ahead.bytes + compiled.allowed.back.bytes : 0) }
}

/**
 * How many steps a filter's matchers hold: reading a character costs about that many, whether or not it's been compiled
 * yet. Counted here without compiling, so what compiling costs can be reckoned before it's paid (lib/filters.ts).
 */
export function filterSteps(f: { words: string[]; allowed?: string[]; loose: boolean }) {
  const lengths = f.words.map((word) => wordText(word).length)
  const sum = (list: number[]) => list.reduce((all, n) => all + n, 0)
  const plain = sum(lengths.map((n) => Math.min(n, FILTER_READS_MAX)))
  const dressed = f.loose ? Math.min(sum(lengths.filter((n) => n <= FILTER_READS_MAX)), FILTER_STEPS_MAX) : 0
  // (Read both ways)
  const allowed = sum((f.allowed ?? []).map((word) => wordText(word).length).filter((n) => n <= FILTER_READS_MAX)) * 2
  return plain + dressed + allowed
}

/**
 * The text with each allowed phrase taken out (a space in its place), left to right as a regular expression's `replace`
 * did: at the first place a phrase ends, read backwards to where it began (no further than what's already out), then
 * forwards for the longest from there. A stretch can be read again at each end, so this reads four times the text at most
 * and stops there, with the phrases still to come left in: what it can't afford to forgive is caught.
 */
function* withoutAllowed({ ahead, back }: NonNullable<CompiledFilter['allowed']>, text: string): Generator<void, string> {
  const ends = yield* ahead.endsIn(text)
  if (!ends.length) {
    ahead.forget()
    return text
  }
  const backwards = [...text].reverse().join('')
  const kept: string[] = []
  let out = 0
  let budget = text.length * 4
  // Many short readings never pause by themselves: this gives way for them
  let sincePause = 0
  for (const end of ends) {
    if (end <= out) continue
    if (budget <= 0) break
    if (sincePause >= 1024) {
      sincePause = 0
      yield
    }
    const from = text.length - end
    const reach = yield* back.reachFrom(backwards, from, Math.min(text.length - out, from + budget))
    budget -= Math.max(reach.read, 1)
    sincePause += Math.max(reach.read, 1)
    if (reach.far < 0) continue
    const start = text.length - reach.far
    kept.push(text.slice(out, start))
    const forward = yield* ahead.reachFrom(text, start, Math.min(text.length, start + Math.max(budget, 0)))
    out = Math.max(end, forward.far)
    budget -= forward.read
    sincePause += forward.read
  }
  kept.push(text.slice(out))
  ahead.forget()
  back.forget()
  return kept.join(' ')
}

/** What a filter caught: which of its words, how it was written (when it was written plainly), and whether a dressed-up spelling gave it away. */
export interface FilterHit { word: string; text: string | null; dressed: boolean }

/**
 * The first of a filter's words that appears in the text, or null, reading a little at a time: each yield is a place to
 * give way to whatever else is waiting (a page is 100,000 characters). filterHit is the same without stopping.
 */
export function* readFilter(c: CompiledFilter, text: string): Generator<void, FilterHit | null> {
  if (!c.strict || !text) return null
  let plain = strictText(text)
  if (c.allowed) plain = yield* withoutAllowed(c.allowed, plain)
  const written = yield* c.strict.first(plain)
  // How it was written: one word's own expression, only now it's known to be there
  if (written !== null) return { word: written, text: bounded([strictSource(written)]).exec(plain)?.[0] ?? written, dressed: false }
  if (!c.dressed) return null
  const word = yield* c.dressed.first(looseText(plain))
  return word === null ? null : { word, text: null, dressed: true }
}

/** The first of a filter's words that appears in the text, or null. */
export function filterHit(c: CompiledFilter, text: string): FilterHit | null {
  const reading = readFilter(c, text)
  let step = reading.next()
  while (!step.done) step = reading.next()
  return step.value
}

/** Whether one word or phrase appears in the text: whole words, any capitals, a trailing * for any ending. */
export function filterMatches(pattern: string, text: string, loose = false) {
  return !!filterHit(compileFilter({ words: [pattern], loose }), text)
}

// ------------------------------------------------------------------ links
// The endings a bare name needs to count as a link ("bit-barn.example", no https). With a scheme or www. anything counts.
const ENDINGS = new Set(('com net org io gg co dev app me xyz info biz tv ly to us uk de fr ru cn jp nl se no fi es it pl br au ca in ch at be dk eu ie nz za mx ar kr tw hk sg ' +
  'site online top shop store club live link click cc ws su tk ml ga cf gq pw icu vip win bid cam lol zip mov fun pro art blog cloud email game games news page social space tech wiki world chat ' +
  'edu gov mil int name mobi tel asia ai sh is im fm am gl gd la example test lan').split(' '))

export interface FoundLink { raw: string; host: string; path: string }

const TAIL = `[^\\s<>"'\`)\\]]*`

/** Every link in a text: with a scheme, starting www., a bare name with a known ending, or one written "name dot com". */
export function linksInText(text: string): FoundLink[] {
  const found = new Map<string, FoundLink>()
  const add = (raw: string, address: string) => {
    let url: URL
    try { url = new URL(address) } catch { return }
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!host.includes('.') && host !== 'localhost') return
    if (!found.has(raw)) found.set(raw, { raw, host, path: url.pathname })
  }
  const t = text.normalize('NFKC')
  let rest = t
  for (const m of t.matchAll(new RegExp(`\\bhttps?://${TAIL}`, 'gi'))) { add(m[0], m[0]); rest = rest.replace(m[0], ' ') }
  for (const m of rest.matchAll(new RegExp(`\\bwww\\.${TAIL}`, 'gi'))) { add(m[0], `https://${m[0]}`); rest = rest.replace(m[0], ' ') }
  // name[.]com, name(dot)com, name dot com
  const spelled = rest.replace(/\s*(?:\[\.\]|\(\.\)|\[dot\]|\(dot\)|\{dot\})\s*/gi, '.').replace(/([a-z0-9-])\s+dot\s+([a-z0-9-])/gi, '$1.$2')
  const bare = new RegExp(`(?<![@\\w.\\-/])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+([a-z]{2,24}))(?![\\w-])(/${TAIL})?`, 'gi')
  for (const m of spelled.matchAll(bare)) {
    if (!ENDINGS.has(m[2].toLowerCase())) continue
    // An email address is not a link
    if (spelled[(m.index ?? 0) + m[0].length] === '@') continue
    add(m[0], `https://${m[0]}`)
  }
  return [...found.values()]
}

/** A site as it is kept on a list: its name, without a scheme, www. or a path. Null when it isn't one. */
export function normalizeSite(input: string): string | null {
  const s = input.trim().toLowerCase()
  if (!s) return null
  let host: string
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname } catch { return null }
  host = host.replace(/^www\./, '').replace(/\.$/, '')
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,24}$/.test(host) ? host : null
}

/** Whether a link's host is a listed site: the site itself or any name under it. */
export const hostIsSite = (host: string, site: string) => host === site || host.endsWith(`.${site}`)

/** An invite, by how its address reads: Slandr's own shape on any instance, or Discord's. */
export function inviteIn(link: FoundLink): { kind: 'slandr' | 'discord'; code: string } | null {
  const host = link.host.replace(/^www\./, '')
  if (host === 'discord.gg') return { kind: 'discord', code: link.path.slice(1) }
  if ((host === 'discord.com' || host === 'discordapp.com') && link.path.startsWith('/invite/')) return { kind: 'discord', code: link.path.slice(8) }
  const m = /^\/i\/([A-Za-z0-9_-]{2,64})\/?$/.exec(link.path)
  return m ? { kind: 'slandr', code: m[1] } : null
}

export const LINK_SITE_MODES = ['any', 'only', 'except'] as const
export const LINK_SITES_MAX = 200
export type LinkWhy = 'invite' | 'scam' | 'site' | 'channel'

export const LinkRulesSchema = z.object({
  // Invites to other servers, here or on any other instance
  invites: z.boolean().default(false),
  // The instance's list of known scam sites
  scam: z.boolean().default(false),
  sites: z.enum(LINK_SITE_MODES).default('any'),
  siteList: z.array(z.string().trim().min(1).max(253)).max(LINK_SITES_MAX).default([]),
  noLinkChannelIds: ids(200),
  action: z.enum(FILTER_ACTIONS).default('refuse'),
  timeoutMinutes: minutes.default(10),
  report: z.boolean().default(false),
  exemptRoleIds: ids(50),
})
export type LinkRules = z.infer<typeof LinkRulesSchema>
export const LINK_DEFAULTS: LinkRules = LinkRulesSchema.parse({})

// ------------------------------------------------------------------ spam limits and raids
export const SpamRulesSchema = z.object({
  // More than this many messages in this many seconds
  burstMax: z.number().int().min(2).max(60).default(6),
  burstSeconds: z.number().int().min(1).max(60).default(5),
  // The same message this many times in this many seconds
  repeatMax: z.number().int().min(1).max(20).default(3),
  repeatSeconds: z.number().int().min(10).max(600).default(60),
  // This many people or more mentioned in one message
  mentions: z.number().int().min(2).max(50).default(5),
  timeoutMinutes: minutes.default(10),
  report: z.boolean().default(true),
  exemptRoleIds: ids(50),
})
export type SpamRules = z.infer<typeof SpamRulesSchema>
export const SPAM_DEFAULTS: SpamRules = SpamRulesSchema.parse({})

export const RAID_AGE_GATES = ['never', 'raid', 'always'] as const
/** How old an account must be, where a server asks: an hour, a day, a week. */
export const RAID_AGE_MINUTES = [60, 1440, 10080] as const
/** How long after a raid the account-age gate holds, when it holds only then. */
export const RAID_GATE_MINUTES = 60

export const RaidRulesSchema = z.object({
  // A raid is this many people joining within this many seconds
  joins: z.number().int().min(3).max(200).default(10),
  seconds: z.number().int().min(10).max(600).default(60),
  autoLockdown: z.boolean().default(false),
  // 0: until a moderator lifts it
  liftMinutes: z.number().int().min(0).max(1440).default(30),
  ageGate: z.enum(RAID_AGE_GATES).default('never'),
  ageMinutes: z.union([z.literal(60), z.literal(1440), z.literal(10080)]).default(1440),
})
export type RaidRules = z.infer<typeof RaidRulesSchema>
export const RAID_DEFAULTS: RaidRules = RaidRulesSchema.parse({})

/** What a server keeps of the three, as stored: any part may be missing and takes its defaults. */
export interface SafetyRules { spam?: Partial<SpamRules>; raid?: Partial<RaidRules>; links?: Partial<LinkRules> }
export const spamRulesOf = (r: SafetyRules | null | undefined): SpamRules => ({ ...SPAM_DEFAULTS, ...r?.spam })
export const raidRulesOf = (r: SafetyRules | null | undefined): RaidRules => ({ ...RAID_DEFAULTS, ...r?.raid })
export const linkRulesOf = (r: SafetyRules | null | undefined): LinkRules => ({ ...LINK_DEFAULTS, ...r?.links })

// ------------------------------------------------------------------ held messages
/** A held message nobody answers is dropped after this long, and its sender told. */
export const HELD_DAYS = 3
// How many waiting messages a moderator's list gives at once, the oldest first
export const HELD_LISTED = 200

/** A held message as its sender sees it, in place in the channel. */
export interface HeldMine {
  id: string
  channelId: string
  parentId: string | null
  content: string
  title: string | null
  files: number
  createdAt: string
}

/** A held message as the moderators see it, in Server settings → Reports. */
export interface HeldView extends HeldMine {
  channelName: string | null
  author: { id: string; name: string; image: string | null; joinedAt: string | null; roles: string[] }
  by: 'filter' | 'links'
  /** The filter's name, or what the link rule was about */
  heldBy: string
  /** The words as they were written, to mark in the text; null when a dressed-up spelling gave it away */
  hit: string | null
  word: string | null
  dropsAt: string
  /** Its pictures' alt text (0.9.18), which the filters read too: what the moderator is asked to post with it */
  alts: string[]
}

export const RefuseHeldSchema = z.object({
  note: z.string().trim().max(300).optional(),
  timeoutMinutes: minutes.optional(),
})

// ------------------------------------------------------------------ cleaning up after one person
export const DELETE_RECENT_HOURS = [1, 24, 168] as const
export const DeleteRecentSchema = z.object({
  hours: z.union([z.literal(1), z.literal(24), z.literal(168)]),
  // One channel only; without it, every channel where the moderator holds Manage messages
  channelId: z.string().uuid().optional(),
})

// ------------------------------------------------------------------ the instance's lists
/** A ready-made list, shipped beside the app as a file. */
export interface ReadyList {
  id: string
  name: string
  count: number
  /** Where it comes from and under what licence, as its file says */
  source: string
  licence: string
  version: string
  /** A filter of the instance (or of this server) started from it */
  inUse: boolean
}

/** Filters as a file: what one Slandr exports and another imports. No channels, roles or people. */
export const FiltersFileSchema = z.object({
  slandr: z.literal('filters'),
  version: z.literal(1),
  filters: z.array(FilterSchema.pick({ name: true, words: true, allowed: true, loose: true, action: true, timeoutMinutes: true, report: true })).max(100),
})
export type FiltersFile = z.infer<typeof FiltersFileSchema>

export interface ScamListView {
  enabled: boolean
  url: string
  count: number
  fetchedAt: string | null
  error: string | null
  /** Sites this instance adds, and sites it never blocks whatever the list says */
  own: string[]
  never: string[]
}

export const ScamListSchema = z.object({
  enabled: z.boolean().optional(),
  url: z.string().trim().max(500).refine((u) => u === '' || /^https:\/\//i.test(u), tk('An https:// address')).optional(),
  own: z.array(z.string().trim().min(1).max(253)).max(1000).optional(),
  never: z.array(z.string().trim().min(1).max(253)).max(1000).optional(),
})

export interface InstanceSafety {
  filters: FilterView[]
  lists: ReadyList[]
  scam: ScamListView
  /** A plugin that looks at each uploaded picture; none ships with Slandr */
  scanner: { installed: boolean }
}

// ------------------------------------------------------------------ age-restricted channels
export const AgeAnswerSchema = z.object({ adult: z.boolean() })
