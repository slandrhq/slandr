import i18n from 'i18next'
import { BUILTIN_BADGES, BUILTIN_BADGE_KINDS, CLEANUP_AGES, LOCK_INFO, languageOf } from '@slandr/shared'
import { andList, fullDateTime, labelList, unitWords } from '../../lib/clock'
import { storageSize } from '../../lib/bytes'
import { CHAIN_DEPTH_WORDS, conditionsInWords, withArticle } from '../../lib/hosting'

/**
 * The audit log's words (Instance admin → Audit log, 6.6): one entry as the design's What column reads it, Who being the
 * column before ("removed Ana from the server"). Its own module since 0.9.20, so a unit test can hold every action the
 * server writes to a phrase (test/unit/audit-words.test.mjs).
 *
 * Plain functions, read while the page draws: they translate with the app's i18next itself (`t` below); the page calls
 * useTranslation, so a change of language draws them again. Each case is a whole message; a clause that only adds to the
 * end of a whole one (" (Undo)", "; …") is a message that takes the clause as its value.
 */
const t = i18n.t.bind(i18n)

export interface AuditEntry {
  id: string
  createdAt: string
  category: 'roles' | 'moderation' | 'servers' | 'access' | 'badges' | 'hosting'
  action: string
  details: Record<string, unknown>
  actor: { id: string; name: string; image: string | null } | null
  actorName: string | null
  target: { id: string; name: string } | null
  server: { id: string | null; name: string } | null
}

// What nobody did: a raid seen, a lockdown or a ban that started or ended by itself, a webhook turned off after its
// calls kept failing. Its words are a whole sentence.
const BY_ITSELF = new Set(['server.raid', 'member.ban-ended', 'member.ban-signals-dropped', 'instance.ban-signals-dropped', 'instance.ban-ended', 'outgoing_webhook.off', 'email.proposal-expired', 'instance.retention'])
export const byItself = (e: AuditEntry) => !e.actor && !e.actorName && (e.details.auto === true || BY_ITSELF.has(e.action) || (e.action === 'hosting.grant' && e.details.how === 'earned'))

/** The Who column: a person, a deleted account, or Automatic. */
export function whoOf(e: AuditEntry) {
  if (byItself(e)) return t('Automatic')
  if (!e.actorName) return t('A deleted account')
  return e.actor ? e.actorName : t('{{name}} (deleted)', { name: e.actorName })
}
/** The Where column: a server (deleted or not), or the instance. */
export const whereOf = (e: AuditEntry) => (e.server ? (e.server.id ? e.server.name : t('{{server}} (deleted)', { server: e.server.name })) : t('Instance'))

/** An action this app has no words for (a release behind its server), plainly, with its name to search by. */
export const unknownAction = (e: AuditEntry) => t('made a change ({{action}})', { action: e.action })

// English's article before a rank ("a Host", "an Admin"): the sentences that use it are two whole messages each
const an = (word: unknown) => withArticle(String(word)).startsWith('an ')
// A clause that follows a whole one after a semicolon: the language puts them side by side its own way
const then = (first: string, next: string) => t('{{first}}; {{then}}', { first, then: next })

/** "turned the nightly backup off", "moved the nightly backup to 09:15 UTC and set the machine to keep 7 backups" */
function backupScheduleWords(d: Record<string, unknown>) {
  const before = (d.before ?? {}) as { nightly?: boolean; timeUtc?: string; keep?: number }
  const parts: string[] = []
  if (before.nightly !== d.nightly) parts.push(d.nightly ? t('turned the nightly backup on, at {{time}} UTC', { time: d.timeUtc }) : t('turned the nightly backup off'))
  else if (before.timeUtc !== d.timeUtc) parts.push(t('moved the nightly backup to {{time}} UTC', { time: d.timeUtc }))
  if (before.keep !== d.keep) {
    parts.push(before.keep !== undefined
      ? t('set the machine to keep {{count}} backups (it kept {{before}})', { count: Number(d.keep), before: before.keep, defaultValue_one: 'set the machine to keep {{count}} backup (it kept {{before}})' })
      : t('set the machine to keep {{count}} backups', { count: Number(d.keep), defaultValue_one: 'set the machine to keep {{count}} backup' }))
  }
  return andList(parts) || t('changed the nightly backup')
}

function verificationWords(v: unknown) {
  switch (v) {
    case 'off': return t('turned email verification off')
    case 'servers': return t('let servers require a verified email')
    case 'everywhere': return t('required a verified email everywhere')
    default: return t('set email verification to {{value}}', { value: v })
  }
}

/** One instance setting changed, as Instance admin's pages name it */
function settingWords(key: string, v: unknown) {
  switch (key) {
    case 'name': return t('renamed the instance “{{name}}”', { name: v })
    case 'openRegistration': return v ? t('opened registration') : t('closed registration')
    // (0.10.0)
    case 'serverInvitesCreateAccounts': return v ? t('let server invites create accounts') : t('stopped server invites from creating accounts')
    case 'serverInviteSignUps': return v === null ? t('took away the limit on accounts each server invite creates') : t('let each server invite create {{count}} accounts', { count: Number(v), defaultValue_one: 'let each server invite create {{count}} account' })
    // Group invites from servers (0.10.0 k4c5)
    case 'serverGroupInvites': return v ? t('let servers make group invites') : t('stopped servers making group invites')
    // The sign-up check (0.10.0, K4)
    case 'signUpCheck': return v === 'off' ? t('turned the sign-up check off') : t('turned the built-in sign-up check on')
    case 'publicServers': return v ? t('turned public servers on') : t('turned public servers off')
    case 'landingPage': return v ? t('turned the front page on') : t('turned the front page off')
    case 'whoRunsLine': return v ? t('said who runs the instance on the sign-in page, the front page and the Guide') : t('stopped saying who runs the instance')
    // Instance admin → Front page (0.9.18)
    case 'searchHidden': return v ? t('kept the instance out of search engines') : t('let search engines list the instance again')
    // Where its Admins publish its source (1.0.0, Front page)
    case 'sourceUrl': return v ? t('said the source of what runs here is at {{url}}', { url: v }) : t('cleared the instance’s own source address')
    case 'versionCheck': return v ? t('turned on the check for a newer Slandr') : t('turned off the check for a newer Slandr')
    case 'defaultServerSlots': return t('set the default server slots to {{value}}', { value: v })
    case 'emailVerification': return verificationWords(v)
    case 'botsPerAccount': return t('set bots per account to {{value}}', { value: v })
    case 'linkPreviews': return v ? t('turned link previews on') : t('turned link previews off')
    case 'loosePreviews': return v ? t('turned on previews for more sites, pictures held back') : t('turned off previews for more sites')
    // Messages → Largest file people can attach
    case 'attachmentLimitMb': return t('set the largest file people can attach to {{size}}', { size: storageSize(Number(v) * 1024 ** 2) })
    default: return t('changed {{setting}}', { setting: key })
  }
}

/** Front page → Language (0.9.20): what changed, each language in its own name ("set the front page’s language to Español (it was English); turned off 日本語") */
function languageWords(d: Record<string, unknown>) {
  const name = (code: unknown) => languageOf(String(code))?.name ?? String(code)
  const codes = (v: unknown) => (Array.isArray(v) ? v.map(name) : [])
  const parts = [
    d.language ? (d.was ? t('set the front page’s language to {{language}} (it was {{was}})', { language: name(d.language), was: name(d.was) }) : t('set the front page’s language to {{language}}', { language: name(d.language) })) : '',
    codes(d.on).length ? t('turned on {{languages}}', { languages: andList(codes(d.on)) }) : '',
    codes(d.off).length ? t('turned off {{languages}}', { languages: andList(codes(d.off)) }) : '',
  ].filter(Boolean)
  return parts.length ? parts.reduce(then) : t('changed the languages people can choose')
}

/** What a cleanup removed, counted: "4,090 files in messages" */
function cleanedWords(what: unknown, n: number) {
  switch (what) {
    case 'attachments': return t('{{count, number}} files in messages', { count: n, defaultValue_one: '{{count, number}} file in messages' })
    case 'dm-attachments': return t('{{count, number}} files in direct messages and groups', { count: n, defaultValue_one: '{{count, number}} file in direct messages and groups' })
    case 'downloads': return t('{{count, number}} data downloads and waiting archives', { count: n, defaultValue_one: '{{count, number}} data download or waiting archive' })
    case 'avatars': return t('{{count, number}} deactivated accounts’ avatars', { count: n, defaultValue_one: '{{count, number}} deactivated account’s avatar' })
    case 'orphans': return t('{{count, number}} files nothing referred to', { count: n, defaultValue_one: '{{count, number}} file nothing referred to' })
    case 'audit': return t('{{count, number}} audit log entries', { count: n, defaultValue_one: '{{count, number}} audit log entry' })
    default: return t('{{count, number}} items', { count: n, defaultValue_one: '{{count, number}} item' })
  }
}

/** A cleanup from Storage (0.9.18): "removed 4,090 files in messages older than 2 years to make room, 1.9 GB (12 held back)". */
function cleanupWords(d: Record<string, unknown>) {
  let what = cleanedWords(d.what, Number(d.count ?? 0))
  if (Array.isArray(d.servers)) what = t('{{what}} in {{servers}}', { what, servers: andList(d.servers.map(String)) })
  const age = CLEANUP_AGES.find((a) => a.id === d.olderThan)
  if (age) what = t('{{what}} older than {{age}}', { what, age: age.months >= 12 ? unitWords(age.months / 12, 'year') : unitWords(age.months, 'month') })
  const size = storageSize(Number(d.bytes ?? 0))
  const held = Number(d.held ?? 0)
  if (held) {
    if (d.ended === 'stopped') return t('removed {{what}} to make room, {{size}} ({{held, number}} held back), stopped partway', { what, size, held })
    if (d.ended === 'failed') return t('removed {{what}} to make room, {{size}} ({{held, number}} held back), then failed', { what, size, held })
    return t('removed {{what}} to make room, {{size}} ({{held, number}} held back)', { what, size, held })
  }
  if (d.ended === 'stopped') return t('removed {{what}} to make room, {{size}}, stopped partway', { what, size })
  if (d.ended === 'failed') return t('removed {{what}} to make room, {{size}}, then failed', { what, size })
  return t('removed {{what}} to make room, {{size}}', { what, size })
}

/** One of the four built in (the instance's, so no server): "turned the built-in badge “Bug hunter” off" */
const builtinBadge = (e: AuditEntry) => !e.server && BUILTIN_BADGE_KINDS.some((k) => BUILTIN_BADGES[k].name === e.details.badge)

/** A badge changed: renamed, its words, its look, as many as were changed at once */
function badgeEditWords(d: Record<string, unknown>) {
  const parts: string[] = []
  if (d.from !== undefined && d.to !== undefined) parts.push(t('renamed the badge “{{from}}” to “{{to}}”', { from: d.from, to: d.to }))
  if (d.description !== undefined) parts.push(d.description === null ? t('put back the built-in words of the badge “{{badge}}”', { badge: d.badge }) : t('changed the description of the badge “{{badge}}”', { badge: d.badge }))
  if (d.look !== undefined) parts.push(t('changed the picture of the badge “{{badge}}”', { badge: d.badge }))
  return andList(parts) || t('changed the badge “{{badge}}”', { badge: d.badge })
}

/** A reply, its start: “Not yet, and only because you’re new…” */
const replyStart = (text: unknown) => (typeof text === 'string' && text ? (text.length > 40 ? `${text.slice(0, 38).trimEnd()}…` : text) : '')

/** A setting an instance Admin locks, by Instance admin's own name for it (LOCK_INFO, drawn as M9 marks it); a key newer than this app, by its key */
const lockName = (key: unknown) => { const info = LOCK_INFO.find((l) => l.key === key); return info ? t(info.label) : String(key) }

/** Hosting (0.9.20, board 20.7): how each Host was made, the answers, the takes, and the ways changed. */
function hostingWords(e: AuditEntry, name: string | null, emailEnabled: boolean): string {
  const d = e.details as Record<string, unknown>
  const who = name ?? t('someone', { context: 'object' })
  switch (e.action) {
    case 'hosting.grant':
      if (d.how === 'earned') return name ? t('{{name}} became a Host: met the conditions for earning it', { name }) : t('Someone became a Host: met the conditions for earning it')
      if (d.how === 'invite') {
        if (d.by) return d.code ? t('became a Host through {{name}}’s host invite ({{code}})', { name: d.by, code: d.code }) : t('became a Host through {{name}}’s host invite', { name: d.by })
        return d.code ? t('became a Host through a host invite ({{code}})', { code: d.code }) : t('became a Host through a host invite')
      }
      if (d.how === 'new-account') return t('became a Host at sign-up: new accounts start as Hosts')
      // By hand on Users: the Roles entry beside it says "made … a Host" already; this one says how
      if (d.everyone) return t('made {{name}} a Host, with New accounts start as Hosts', { name: who })
      if (!d.from) return t('gave {{name}} the Host role on Users', { name: who })
      return an(d.from) ? t('gave {{name}} the Host role on Users (was an {{rank}})', { name: who, rank: d.from }) : t('gave {{name}} the Host role on Users (was a {{rank}})', { name: who, rank: d.from })
    case 'hosting.request.approve': {
      const reply = replyStart(d.reply)
      return reply ? t('approved {{name}}’s request to host servers: made {{name}} a Host (was a User), saying “{{reply}}”', { name: who, reply })
        : t('approved {{name}}’s request to host servers: made {{name}} a Host (was a User)', { name: who })
    }
    case 'hosting.request.decline': {
      const reply = replyStart(d.reply)
      return reply ? t('declined {{name}}’s request to host servers, saying “{{reply}}”', { name: who, reply }) : t('declined {{name}}’s request to host servers', { name: who })
    }
    case 'hosting.take': {
      const below = (d.below as string[] | undefined) ?? []
      let words = an(d.to) ? t('made {{name}} an {{rank}} (was a Host)', { name: who, rank: d.to }) : t('made {{name}} a {{rank}} (was a Host)', { name: who, rank: d.to })
      if (below.length) {
        const names = andList(below)
        const count = below.length
        words = then(words, d.choice === 'demote'
          ? t('the {{count}} Hosts they made, {{names}}, became Users too', { count, names, defaultValue_one: 'the Host they made, {{names}}, became a User too' })
          : t('the {{count}} Hosts they made, {{names}}, kept Host', { count, names, defaultValue_one: 'the Host they made, {{names}}, kept Host' }))
      }
      return d.cut ? t('{{change}}, and more below them kept it (the list stops {{depth}} down)', { change: words, depth: t(CHAIN_DEPTH_WORDS) }) : words
    }
    case 'hosting.take-undone': return d.restored
      ? t('gave {{name}} Host back (Undo), and the {{count}} Hosts below them', { name: who, count: Number(d.restored), defaultValue_one: 'gave {{name}} Host back (Undo), and the Host below them' })
      : t('gave {{name}} Host back (Undo)', { name: who })
    // "the 2nd of 5 this month": English's ordinals (1st, 2nd, 3rd, 4th, 11th, 21st) are i18next's ordinal forms
    case 'hosting.invite': return d.nth
      ? t('made a host invite ({{code}}), the {{count}}th of {{of}} this month', { code: d.code, count: Number(d.nth), of: d.of, ordinal: true, defaultValue_ordinal_one: 'made a host invite ({{code}}), the {{count}}st of {{of}} this month', defaultValue_ordinal_two: 'made a host invite ({{code}}), the {{count}}nd of {{of}} this month', defaultValue_ordinal_few: 'made a host invite ({{code}}), the {{count}}rd of {{of}} this month' })
      : t('made a host invite ({{code}})', { code: d.code })
    case 'hosting.way': {
      const set = (d.settings ?? {}) as Record<string, unknown>
      const turned = d.turned
      switch (d.way) {
        case 'ask': {
          // Who can ask (after the build, 2026-10-27): anyone, or people who meet the conditions picked for asking
          const was = (d.was ?? {}) as Record<string, unknown>
          const c = set.conditions as Parameters<typeof conditionsInWords>[0] | undefined
          const withConditions = set.who === 'conditions' && c
          // (English says "-day wait" for any number: one form, the translations their own)
          if (turned === 'on') return withConditions
            ? t('turned on Ask to host, with a {{count}}-day wait after a decline; who can ask: people who meet these: {{conditions}}', { count: Number(set.waitDays), conditions: conditionsInWords(c, emailEnabled) })
            : t('turned on Ask to host, with a {{count}}-day wait after a decline; who can ask: anyone', { count: Number(set.waitDays) })
          if (turned === 'off') return t('turned off Ask to host')
          if (was.waitDays !== undefined && was.waitDays !== set.waitDays) return t('set Ask to host’s wait after a decline to {{count}} days', { count: Number(set.waitDays), defaultValue_one: 'set Ask to host’s wait after a decline to {{count}} day' })
          return withConditions ? t('set who can ask to host: people who meet these: {{conditions}}', { conditions: conditionsInWords(c, emailEnabled) }) : t('set who can ask to host: anyone')
        }
        case 'invite': {
          if (turned === 'off') return t('turned off Hosts invite Hosts')
          const count = Number(set.perMonth)
          if (turned === 'on') return set.oneGeneration
            ? t('let Hosts make {{count}} host invites a month each, one generation only', { count, defaultValue_one: 'let Hosts make {{count}} host invite a month each, one generation only' })
            : t('let Hosts make {{count}} host invites a month each', { count, defaultValue_one: 'let Hosts make {{count}} host invite a month each' })
          return set.oneGeneration
            ? t('now lets Hosts make {{count}} host invites a month each, one generation only', { count, defaultValue_one: 'now lets Hosts make {{count}} host invite a month each, one generation only' })
            : t('now lets Hosts make {{count}} host invites a month each', { count, defaultValue_one: 'now lets Hosts make {{count}} host invite a month each' })
        }
        case 'earned': {
          if (turned === 'off') return t('turned off Earned automatically')
          const c = set.conditions as Parameters<typeof conditionsInWords>[0] | undefined
          const words = turned === 'on'
            ? (c ? t('turned on Earned automatically: {{conditions}}', { conditions: conditionsInWords(c, emailEnabled) }) : t('turned on Earned automatically'))
            : (c ? t('changed Earned automatically: {{conditions}}', { conditions: conditionsInWords(c, emailEnabled) }) : t('changed Earned automatically'))
          const made = Number(d.madeHosts ?? 0)
          // (English said "1 person became Hosts at once": now "became a Host")
          return made ? then(words, t('{{count}} people became Hosts at once', { count: made, defaultValue_one: '{{count}} person became a Host at once' })) : words
        }
        case 'everyone': return turned === 'off' ? t('turned off New accounts start as Hosts')
          // (English said "made the 1 Users here Hosts": now "the 1 User here a Host")
          : d.madeHosts ? t('turned on New accounts start as Hosts, and made the {{count}} Users here Hosts', { count: Number(d.madeHosts), defaultValue_one: 'turned on New accounts start as Hosts, and made the {{count}} User here a Host' })
            : t('turned on New accounts start as Hosts')
      }
      return t('changed how people become Hosts')
    }
  }
  return unknownAction(e)
}

/** A timeout's length as the moderator picked it: "a minute", "10 minutes", "an hour", "a day", "a week" */
function timeoutLength(minutes: unknown) {
  switch (minutes) {
    case 1: return t('a minute')
    case 60: return t('an hour')
    case 1440: return t('a day')
    case 10080: return t('a week')
    default: return unitWords(Number(minutes), 'minute')
  }
}

/** Slow mode's wait: "30 seconds", "5 minutes", "an hour" */
const slowLength = (seconds: number) => (seconds < 60 ? unitWords(seconds, 'second') : seconds < 3600 ? unitWords(seconds / 60, 'minute') : t('an hour'))

/**
 * One entry in words, as the design's What column reads (Who is the column before). `start`: the words open the line
 * (an entry nobody did, drawn without a Who), so a phrase that begins with a word of the language's own begins as a
 * sentence does: its own message, never a capital put on a translated string.
 */
export function describe(e: AuditEntry, { start = false, emailEnabled = true }: { start?: boolean; emailEnabled?: boolean } = {}): string {
  const d = e.details as Record<string, string | number | boolean | null | undefined | string[]>
  // The person it was done to; unknown, "someone"
  const name = e.target?.name ?? (d.name as string | undefined) ?? null
  const who = name ?? t('someone', { context: 'object' })
  const admin = !!d.byAdmin
  const ch = (c: unknown) => `#${String(c)}`
  if (e.action.startsWith('hosting.')) return hostingWords(e, name, emailEnabled)
  switch (e.action) {
    case 'member.kick': return admin ? t('removed {{name}} from the server as an instance Admin', { name: who }) : t('removed {{name}} from the server', { name: who })
    case 'member.timeout': {
      const length = timeoutLength(d.minutes)
      if (d.reason) return admin ? t('timed {{name}} out for {{length}}, saying “{{reason}}” as an instance Admin', { name: who, length, reason: d.reason }) : t('timed {{name}} out for {{length}}, saying “{{reason}}”', { name: who, length, reason: d.reason })
      return admin ? t('timed {{name}} out for {{length}} as an instance Admin', { name: who, length }) : t('timed {{name}} out for {{length}}', { name: who, length })
    }
    case 'member.timeout-lifted': return t('lifted {{name}}’s timeout', { name: who })
    case 'server.lockdown':
      if (!d.auto) return t('locked the server down')
      if (d.minutes) return start ? t('The server locked down by itself for {{count}} minutes', { count: Number(d.minutes) }) : t('the server locked down by itself for {{count}} minutes', { count: Number(d.minutes) })
      return start ? t('The server locked down by itself') : t('the server locked down by itself')
    case 'server.lockdown-lifted': return !d.auto ? t('lifted the lockdown') : start ? t('The lockdown lifted by itself') : t('the lockdown lifted by itself')
    case 'server.safety': return t('changed the server’s safety settings')
    case 'server.onboarding':
      if (d.acceptAgain) return d.changeNote ? t('changed the server’s rules and asked everyone to accept them again (“{{note}}”)', { note: d.changeNote }) : t('changed the server’s rules and asked everyone to accept them again')
      if (d.letEveryoneKnow) return d.changeNote ? t('changed the server’s onboarding and let everyone know (“{{note}}”)', { note: d.changeNote }) : t('changed the server’s onboarding and let everyone know')
      return t('changed the server’s onboarding')
    // (English said "1 minutes" for a minute's slow mode: now "1 minute")
    case 'channel.slow-mode': return d.seconds ? t('set slow mode in {{channel}} to {{length}}', { channel: ch(d.channel), length: slowLength(Number(d.seconds)) }) : t('turned slow mode off in {{channel}}', { channel: ch(d.channel) })
    // People talking at once in a voice channel (0.9.18, part seven): its own number, or off
    case 'channel.talk-limit': return d.talking
      ? t('let {{count}} people talk at once in {{channel}}', { count: Number(d.talking), channel: d.channel })
      : t('turned off the limit on people talking at once in {{channel}}', { channel: d.channel })
    // Filters with a name and an answer since 0.9.12; entries from before name the one word a filter was.
    case 'filter.add':
      if (!d.filter) return t('added the word filter “{{pattern}}”', { pattern: d.pattern })
      return d.list ? t('added the filter “{{filter}}” ({{count}} words, from the list {{list}})', { filter: d.filter, count: Number(d.words), list: d.list, defaultValue_one: 'added the filter “{{filter}}” ({{count}} word, from the list {{list}})' })
        : t('added the filter “{{filter}}” ({{count}} words)', { filter: d.filter, count: Number(d.words), defaultValue_one: 'added the filter “{{filter}}” ({{count}} word)' })
    case 'filter.change': {
      if (d.was) return d.wordsBefore !== d.words
        ? t('changed the filter “{{filter}}” (it was “{{was}}”): {{count}} words, from {{before}}', { filter: d.filter, was: d.was, count: Number(d.words), before: d.wordsBefore, defaultValue_one: 'changed the filter “{{filter}}” (it was “{{was}}”): {{count}} word, from {{before}}' })
        : t('changed the filter “{{filter}}” (it was “{{was}}”): {{count}} words', { filter: d.filter, was: d.was, count: Number(d.words), defaultValue_one: 'changed the filter “{{filter}}” (it was “{{was}}”): {{count}} word' })
      return d.wordsBefore !== d.words
        ? t('changed the filter “{{filter}}”: {{count}} words, from {{before}}', { filter: d.filter, count: Number(d.words), before: d.wordsBefore, defaultValue_one: 'changed the filter “{{filter}}”: {{count}} word, from {{before}}' })
        : t('changed the filter “{{filter}}”: {{count}} words', { filter: d.filter, count: Number(d.words), defaultValue_one: 'changed the filter “{{filter}}”: {{count}} word' })
    }
    case 'filter.remove': return d.filter ? t('deleted the filter “{{filter}}”', { filter: d.filter }) : t('removed the word filter “{{pattern}}”', { pattern: d.pattern })
    case 'instance.filter.add': return d.list
      ? t('added the filter “{{filter}}” for every server ({{count}} words, from the list {{list}})', { filter: d.filter, count: Number(d.words), list: d.list, defaultValue_one: 'added the filter “{{filter}}” for every server ({{count}} word, from the list {{list}})' })
      : t('added the filter “{{filter}}” for every server ({{count}} words)', { filter: d.filter, count: Number(d.words), defaultValue_one: 'added the filter “{{filter}}” for every server ({{count}} word)' })
    case 'instance.filter.change': return d.wordsBefore !== d.words
      ? t('changed the filter “{{filter}}” for every server: {{count}} words, from {{before}}', { filter: d.filter, count: Number(d.words), before: d.wordsBefore, defaultValue_one: 'changed the filter “{{filter}}” for every server: {{count}} word, from {{before}}' })
      : t('changed the filter “{{filter}}” for every server: {{count}} words', { filter: d.filter, count: Number(d.words), defaultValue_one: 'changed the filter “{{filter}}” for every server: {{count}} word' })
    case 'instance.filter.remove': return t('deleted the filter “{{filter}}” for every server', { filter: d.filter })
    case 'instance.filter.import': return t('imported filters from {{file}}: {{added}} new, {{merged}} added to', { file: d.file, added: d.added, merged: d.merged })
    case 'instance.scam-sites': return d.enabled === true ? t('turned on the list of scam sites') : d.enabled === false ? t('turned off the list of scam sites') : t('changed the list of scam sites')
    // A member's nickname, or their whole server profile, set by a moderator (Members → Edit profile)
    case 'member.nickname':
      if (d.to && d.from) return t('changed {{name}}’s nickname to “{{to}}” (it was “{{from}}”)', { name: who, to: d.to, from: d.from })
      if (d.to) return t('gave {{name}} the nickname “{{to}}”', { name: who, to: d.to })
      return d.from ? t('took {{name}}’s nickname away (it was “{{from}}”)', { name: who, from: d.from }) : t('took {{name}}’s nickname away', { name: who })
    case 'member.profile.clear': return d.from ? t('cleared {{name}}’s server profile (the nickname was “{{from}}”)', { name: who, from: d.from }) : t('cleared {{name}}’s server profile', { name: who })
    case 'user.adult-cleared': return t('cleared {{name}}’s answer to the 18-or-older question', { name: who })
    // (English says "people" for any number of joins: a raid is many)
    case 'server.raid': return d.lockedDown
      ? t('{{count}} people joined within {{seconds}} seconds: a raid, and the server locked down by itself', { count: Number(d.joins), seconds: d.seconds })
      : t('{{count}} people joined within {{seconds}} seconds: a raid', { count: Number(d.joins), seconds: d.seconds })
    case 'server.raid-dismissed': return t('put a raid alert away')
    case 'held.post': return t('posted {{name}}’s message that {{heldBy}} had held', { name: who, heldBy: d.heldBy })
    case 'held.refuse': return d.minutes ? t('didn’t post {{name}}’s message that {{heldBy}} had held, with a timeout', { name: who, heldBy: d.heldBy }) : t('didn’t post {{name}}’s message that {{heldBy}} had held', { name: who, heldBy: d.heldBy })
    case 'member.messages-deleted': {
      const o = { name: who, count: Number(d.count) }
      // An account deleted with everything it posted (0.9.21): the removal is the account's own
      // …and what a hold kept back of it, once the hold let it go (by nobody: the account is gone)
      if (d.erased && d.afterHold) return start
        ? t('A hold ended: {{count}} messages {{name}} posted were deleted, as they asked when deleting their account', { count: o.count, name: d.name })
        : t('a hold ended: {{count}} messages {{name}} posted were deleted, as they asked when deleting their account', { count: o.count, name: d.name })
      if (d.erased) return t('deleted everything they posted here ({{count}} messages), deleting their account', o)
      if (d.hours === 1) return d.withBan ? t('deleted {{count}} of {{name}}’s messages from the last hour, with the ban', o) : t('deleted {{count}} of {{name}}’s messages from the last hour', o)
      if (d.hours === 24) return d.withBan ? t('deleted {{count}} of {{name}}’s messages from the last 24 hours, with the ban', o) : t('deleted {{count}} of {{name}}’s messages from the last 24 hours', o)
      return d.withBan ? t('deleted {{count}} of {{name}}’s messages from the last 7 days, with the ban', o) : t('deleted {{count}} of {{name}}’s messages from the last 7 days', o)
    }
    case 'member.ban-ended':
      // Nobody reviewed a deleted account's ban for good in time (0.9.21): it went, name and all
      if (d.unreviewed) return start ? t('The ban of {{name}}, a deleted account, ended: nobody reviewed it in time', { name: d.name }) : t('the ban of {{name}}, a deleted account, ended: nobody reviewed it in time', { name: d.name })
      if (d.deleted) return start ? t('The ban of {{name}}, a deleted account, ended by itself', { name: d.name }) : t('the ban of {{name}}, a deleted account, ended by itself', { name: d.name })
      return name ? t('{{name}}’s ban ended by itself', { name }) : t('Someone’s ban ended by itself')
    case 'member.ban-length': return d.until ? t('changed {{name}}’s ban to end {{date}}', { name: who, date: fullDateTime(String(d.until)) }) : t('changed {{name}}’s ban to last until it’s lifted', { name: who })
    case 'channel.age-restricted': return d.ageRestricted ? t('marked {{channel}} 18 and over', { channel: ch(d.channel) }) : t('took the 18-and-over mark off {{channel}}', { channel: ch(d.channel) })
    case 'report.resolve': return d.outcome === 'acted' ? t('closed a report about {{name}}, acting on it', { name: d.name ?? who }) : t('dismissed a report about {{name}}', { name: d.name ?? who })
    // Passed up by Slandr (0.9.18): the person reported is the server's only moderator, who can't see it
    case 'report.pass-up':
      if (!d.auto) return t('passed a report about {{name}} to the instance’s Admins', { name: who })
      if (e.server?.name) return start ? t('A report about {{name}} went to the instance’s Admins by itself: nobody else in {{server}} handles reports', { name: who, server: e.server.name }) : t('a report about {{name}} went to the instance’s Admins by itself: nobody else in {{server}} handles reports', { name: who, server: e.server.name })
      return start ? t('A report about {{name}} went to the instance’s Admins by itself: nobody else in the server handles reports', { name: who }) : t('a report about {{name}} went to the instance’s Admins by itself: nobody else in the server handles reports', { name: who })
    case 'call-report.delete': return d.sentAt ? t('deleted {{name}}’s call report from {{date}}', { name: d.name ?? who, date: fullDateTime(String(d.sentAt)) }) : t('deleted {{name}}’s call report', { name: d.name ?? who })
    case 'problem-report.delete': return d.sentAt ? t('deleted {{name}}’s problem report from {{date}}', { name: d.name ?? who, date: fullDateTime(String(d.sentAt)) }) : t('deleted {{name}}’s problem report', { name: d.name ?? who })
    case 'member.ban': {
      const o = { name: who, date: d.until ? fullDateTime(String(d.until)) : '', reason: d.reason }
      if (admin) {
        if (d.until) return d.reason ? t('banned {{name}} as an instance Admin until {{date}}, saying “{{reason}}”', o) : t('banned {{name}} as an instance Admin until {{date}}', o)
        return d.reason ? t('banned {{name}} as an instance Admin, saying “{{reason}}”', o) : t('banned {{name}} as an instance Admin', o)
      }
      if (d.until) return d.reason ? t('banned {{name}} until {{date}}, saying “{{reason}}”', o) : t('banned {{name}} until {{date}}', o)
      return d.reason ? t('banned {{name}}, saying “{{reason}}”', o) : t('banned {{name}}', o)
    }
    // The yearly review of a ban for good (0.9.21): kept with a reason, or nobody reviewed it in time
    case 'member.ban-kept': return d.deleted
      ? t('kept the ban of {{name}}, a deleted account, for another year, saying “{{reason}}”', { name: d.name, reason: d.reason })
      : t('kept {{name}}’s ban for another year, saying “{{reason}}”', { name: who, reason: d.reason })
    case 'member.ban-keep-undone': return d.deleted
      ? t('undid keeping the ban of {{name}}, a deleted account', { name: d.name })
      : t('undid keeping {{name}}’s ban', { name: who })
    case 'member.ban-signals-dropped': return start
      ? t('Nobody reviewed {{name}}’s ban in time: what it kept to spot a new account of theirs was deleted, and the ban stays', { name: who })
      : t('nobody reviewed {{name}}’s ban in time: what it kept to spot a new account of theirs was deleted, and the ban stays', { name: who })
    case 'instance.ban-kept': return d.deleted
      ? t('kept the instance’s ban of {{name}}, a deleted account, for another year, saying “{{reason}}”', { name: d.name, reason: d.reason })
      : t('kept the instance’s ban of {{name}} for another year, saying “{{reason}}”', { name: who, reason: d.reason })
    case 'instance.ban-lifted': return t('lifted the instance’s ban of {{name}}, who stays deactivated', { name: who })
    case 'instance.ban-signals-dropped': return start
      ? t('Nobody reviewed the instance’s ban of {{name}} in time: what it kept to spot a new account of theirs was deleted, and the ban stays', { name: who })
      : t('nobody reviewed the instance’s ban of {{name}} in time: what it kept to spot a new account of theirs was deleted, and the ban stays', { name: who })
    case 'instance.ban-ended': return start
      ? t('The instance’s ban of {{name}}, a deleted account, ended: nobody reviewed it in time', { name: d.name })
      : t('the instance’s ban of {{name}}, a deleted account, ended: nobody reviewed it in time', { name: d.name })
    case 'member.unban': return d.deleted ? t('lifted the ban of {{name}}, a deleted account', { name: d.name }) : t('lifted {{name}}’s ban', { name: who })
    // Ban evasion (0.9.18, part four): an account that may belong to someone banned, let in by a moderator; or flagged to the Admins and found to be someone else
    case 'member.let-in': return t('let {{name}} in after a ban check', { name: who })
    case 'user.flag-dismissed': return t('put away a ban check on {{name}}', { name: who })
    // A deleted account's instance ban for abuse (0.9.18, part four), removed by an Admin
    case 'user.kept-ban-removed': return t('removed what was kept of {{name}}, a deleted account deactivated for abuse', { name: d.name })
    case 'voice.mute': return t('muted {{name}} for everyone in {{channel}}', { name: who, channel: d.channel })
    case 'voice.unmute': return t('unmuted {{name}} in {{channel}}', { name: who, channel: d.channel })
    case 'voice.deafen': return t('deafened {{name}} for everyone in {{channel}}', { name: who, channel: d.channel })
    case 'voice.undeafen': return t('undeafened {{name}} in {{channel}}', { name: who, channel: d.channel })
    case 'voice.stop-video': return t('turned off {{name}}’s video in {{channel}}', { name: who, channel: d.channel })
    case 'voice.allow-video': return t('allowed {{name}}’s video again in {{channel}}', { name: who, channel: d.channel })
    case 'voice.stop-screen': return t('stopped {{name}}’s screen share in {{channel}}', { name: who, channel: d.channel })
    case 'voice.allow-screen': return t('allowed {{name}} to share their screen again in {{channel}}', { name: who, channel: d.channel })
    case 'voice.stop-screen-sound': return t('turned off the sound of {{name}}’s screen share in {{channel}}', { name: who, channel: d.channel })
    case 'voice.allow-screen-sound': return t('allowed the sound of {{name}}’s screen share again in {{channel}}', { name: who, channel: d.channel })
    case 'voice.move': return t('moved {{name}} from {{channel}} to {{to}}', { name: who, channel: d.channel, to: d.to })
    case 'voice.disconnect': return t('disconnected {{name}} from {{channel}}', { name: who, channel: d.channel })
    // The line to talk (0.9.18, part seven): Take out, by whoever runs the call
    case 'voice.line-out': return t('took {{name}} out of the line to talk in {{channel}}', { name: who, channel: d.channel })
    // A raid alert's Mute everyone who joined in the last hour, and its Unmute them (0.9.18, part seven)
    case 'voice.raid-mute': return d.count
      ? t('muted everyone who joined in the last hour, {{count}} people: {{names}}', { count: Number(d.count), names: andList(Array.isArray(d.names) ? d.names : []), defaultValue_one: 'muted everyone who joined in the last hour, {{count}} person: {{names}}' })
      : t('muted everyone who joined in the last hour, nobody yet')
    case 'voice.raid-unmute': return d.count
      ? t('unmuted the {{count}} people the raid alert muted: {{names}}', { count: Number(d.count), names: andList(Array.isArray(d.names) ? d.names : []), defaultValue_one: 'unmuted the {{count}} person the raid alert muted: {{names}}' })
      : t('stopped the raid alert muting newcomers')
    // Badges (0.9.19, part nine, 19.45)
    case 'badge.make': return t('made the badge “{{badge}}”', { badge: d.badge })
    case 'badge.edit': return badgeEditWords(d)
    case 'badge.picture': return t('changed the picture of the badge “{{badge}}”', { badge: d.badge })
    case 'badge.on': return builtinBadge(e) ? t('turned the built-in badge “{{badge}}” back on', { badge: d.badge }) : t('turned the badge “{{badge}}” back on', { badge: d.badge })
    case 'badge.off': return builtinBadge(e) ? t('turned the built-in badge “{{badge}}” off', { badge: d.badge }) : t('turned the badge “{{badge}}” off', { badge: d.badge })
    case 'badge.delete': return d.holders
      ? t('deleted the badge “{{badge}}”, which {{count}} people held', { badge: d.badge, count: Number(d.holders), defaultValue_one: 'deleted the badge “{{badge}}”, which {{count}} person held' })
      : t('deleted the badge “{{badge}}”', { badge: d.badge })
    case 'badge.give': return d.restored ? t('gave {{name}} the badge “{{badge}}” back (Undo)', { name: who, badge: d.badge }) : t('gave {{name}} the badge “{{badge}}”', { name: who, badge: d.badge })
    case 'badge.take': return t('took the badge “{{badge}}” from {{name}}', { name: who, badge: d.badge })
    case 'badge.limit': return t('let each server make up to {{count}} badges (it was {{before}})', { count: Number(d.to), before: d.from, defaultValue_one: 'let each server make up to {{count}} badge (it was {{before}})' })
    case 'instance-role.create': return t('created the instance role “{{role}}”', { role: d.role })
    case 'instance-role.update': return d.renamedFrom ? t('renamed the instance role “{{from}}” to “{{role}}”', { from: d.renamedFrom, role: d.role }) : t('changed what the instance role “{{role}}” can do', { role: d.role })
    case 'instance-role.reorder': return t('reordered the instance roles')
    case 'instance-role.delete': return t('deleted the instance role “{{role}}”', { role: d.role })
    // …with Undo, and (0.9.20) each Host who became a User with the one whose Host was taken away
    case 'user.role': {
      const o = { name: who, rank: d.to, was: d.from }
      let words = !d.from ? (an(d.to) ? t('made {{name}} an {{rank}}', o) : t('made {{name}} a {{rank}}', o))
        : an(d.to) ? (an(d.from) ? t('made {{name}} an {{rank}} (was an {{was}})', o) : t('made {{name}} an {{rank}} (was a {{was}})', o))
          : an(d.from) ? t('made {{name}} a {{rank}} (was an {{was}})', o) : t('made {{name}} a {{rank}} (was a {{was}})', o)
      if (d.undo) words = t('{{change}} (Undo)', { change: words })
      if (d.take) words = t('{{change}}, as Host was taken from {{name}}', { change: words, name: d.take })
      return words
    }
    case 'user.slots': return d.to === null ? t('put {{name}}’s server slots back to the default', { name: who }) : t('set {{name}}’s server slots to {{value}}', { name: who, value: d.to })
    case 'user.avatar-removed': return t('removed {{name}}’s avatar', { name: who })
    case 'user.restore': return t('restored {{name}}’s account', { name: who })
    case 'user.deactivate':
      if (d.forAbuse) return d.reason ? t('deactivated {{name}}’s account for abuse, saying “{{reason}}”', { name: who, reason: d.reason }) : t('deactivated {{name}}’s account for abuse', { name: who })
      return d.reason ? t('deactivated {{name}}’s account, saying “{{reason}}”', { name: who, reason: d.reason }) : t('deactivated {{name}}’s account', { name: who })
    case 'user.password-reset':
      return d.method === 'email' ? t('emailed {{name}} a password reset link', { name: who }) : d.method === 'request' ? t('answered {{name}}’s request for a new password', { name: who }) : t('made a password reset link for {{name}}', { name: who })
    // (0.10.0 F9, W11-9) a request dismissed without a link
    case 'user.reset-request-dismissed': return t('dismissed {{name}}’s request for a new password', { name: who })
    case 'instance.creator': return t('handed the Creator role to {{name}}', { name: who })
    case 'user.two-factor-off': return t('turned off {{name}}’s two-factor authentication', { name: who })
    // Demo accounts (0.9.19)
    case 'user.demo-made': return t('made the demo account {{name}}', { name: who })
    case 'user.demo': return !d.from ? t('made {{name}} a demo account', { name: who })
      : an(d.from) ? t('made {{name}} a demo account (was an {{was}})', { name: who, was: d.from }) : t('made {{name}} a demo account (was a {{was}})', { name: who, was: d.from })
    case 'user.demo-off': return t('turned {{name}} back into an ordinary account', { name: who })
    case 'user.demo-token': return t('made a new token for the demo account {{name}} ({{prefix}}…), and the ones before stopped working', { name: who, prefix: d.prefix })
    case 'user.demo-token-off': return t('revoked the demo account {{name}}’s token', { name: who })
    case 'user.demo-edit': return d.renamedFrom ? t('renamed the demo account {{from}} to {{name}}', { from: d.renamedFrom, name: who }) : t('changed the About of the demo account {{name}}', { name: who })
    case 'user.demo-deleted': return t('deleted the demo account {{name}}', { name: d.name })
    case 'sign-in.provider-added': return d.enabled === false ? t('added {{name}} as a way to sign in (off)', { name: d.name }) : t('added {{name}} as a way to sign in', { name: d.name })
    // Each case a whole message: turned off or not, a new issuer or not, a new secret or not
    case 'sign-in.provider-changed': {
      const o = { name: d.name, issuer: d.issuer, was: d.issuerWas }
      if (d.enabled === false) {
        if (d.issuerWas) return d.secretChanged ? t('changed the {{name}} sign-in and turned it off, to {{issuer}} (it was {{was}}), with a new secret', o) : t('changed the {{name}} sign-in and turned it off, to {{issuer}} (it was {{was}})', o)
        return d.secretChanged ? t('changed the {{name}} sign-in and turned it off, with a new secret', { name: d.name }) : t('changed the {{name}} sign-in and turned it off', { name: d.name })
      }
      if (d.issuerWas) return d.secretChanged ? t('changed the {{name}} sign-in, to {{issuer}} (it was {{was}}), with a new secret', o) : t('changed the {{name}} sign-in, to {{issuer}} (it was {{was}})', o)
      return d.secretChanged ? t('changed the {{name}} sign-in, with a new secret', { name: d.name }) : t('changed the {{name}} sign-in', { name: d.name })
    }
    case 'sign-in.provider-removed': return t('removed {{name}} as a way to sign in', { name: d.name })
    case 'sign-in.password-count': return d.on
      ? t('turned on the limit of wrong passwords for each account from all addresses')
      : t('turned off the limit of wrong passwords for each account from all addresses')
    // A provider pointed at another issuer (0.9.18): the connections made through the old one went with it
    case 'sign-in.connections-dropped': return d.auto
      ? t('{{count}} people were disconnected from {{name}}: it signs in through {{issuer}} now, not the issuer they connected', { count: Number(d.people), name: d.name, issuer: d.issuer, defaultValue_one: '{{count}} person was disconnected from {{name}}: it signs in through {{issuer}} now, not the issuer they connected' })
      : t('disconnected {{count}} people from {{name}}: it signs in through {{issuer}} now, not the issuer they connected', { count: Number(d.people), name: d.name, issuer: d.issuer, defaultValue_one: 'disconnected {{count}} person from {{name}}: it signs in through {{issuer}} now, not the issuer they connected' })
    case 'instance.theme.install': return t('installed the theme {{name}}', { name: d.name })
    case 'instance.theme.remove': return t('removed the theme {{name}}', { name: d.name })
    // The order people see them in (0.9.14), first to last
    case 'instance.theme.order': return Array.isArray(d.names) ? t('reordered the themes: {{themes}}', { themes: labelList(d.names) }) : t('reordered the themes')
    // Servers' own themes (0.9.18): whether servers may upload them, and one removed by an Admin, with the reason its moderators see
    case 'instance.theme.server-uploads': return d.on ? t('let servers upload themes of their own') : t('stopped servers uploading themes of their own')
    case 'instance.server-theme.remove': return d.reason
      ? t('removed the theme {{name}} that “{{server}}” uploaded, saying “{{reason}}”', { name: d.name, server: d.server, reason: d.reason })
      : t('removed the theme {{name}} that “{{server}}” uploaded', { name: d.name, server: d.server })
    case 'server.theme.removed': return d.reason
      ? t('removed the server’s theme {{name}} as an instance Admin, saying “{{reason}}”', { name: d.name, reason: d.reason })
      : t('removed the server’s theme {{name}} as an instance Admin', { name: d.name })
    // A server's theme, chosen in Server settings → Theme, with the one for members on the other kind
    case 'server.theme':
      if (!d.theme) return t('let members use their own themes in the server again')
      return d.partner ? t('set the server’s theme to {{theme}}, and {{partner}} for members on the other kind', { theme: d.theme, partner: d.partner }) : t('set the server’s theme to {{theme}}', { theme: d.theme })
    case 'server.theme.upload': return d.replaced ? t('uploaded the theme {{name}} in place of {{replaced}}', { name: d.name, replaced: d.replaced }) : t('uploaded the theme {{name}}', { name: d.name })
    case 'server.theme.remove': return t('removed the uploaded theme {{name}}', { name: d.name })
    case 'instance.twitch.on': return t('set up Twitch previews with a Twitch app')
    case 'instance.twitch.off': return t('turned Twitch previews off')
    case 'instance.sign-up-check': return d.secretReplaced ? t('chose hCaptcha for the sign-up check, with a new secret key') : t('chose hCaptcha for the sign-up check')
    case 'instance.klipy.on': return t('turned GIF search with Klipy on')
    case 'instance.klipy.off': return t('turned GIF search with Klipy off')
    // A rating's letters (G, PG, PG-13, R) as Klipy names them
    case 'instance.klipy.rating': return d.before ? t('set GIF ratings to {{rating}} (it was {{before}})', { rating: String(d.rating).toUpperCase(), before: String(d.before).toUpperCase() }) : t('set GIF ratings to {{rating}}', { rating: String(d.rating).toUpperCase() })
    // What's kept for a time (0.9.19, part ten), removed once a day as it passes its time
    case 'instance.retention': {
      const things = labelList([
        d.reports ? t('{{count}} reports a year old', { count: Number(d.reports), defaultValue_one: '{{count}} report a year old' }) : '',
        d.held ? t('{{count}} held messages’ records a year old', { count: Number(d.held), defaultValue_one: '{{count}} held message’s record a year old' }) : '',
        d.audit ? t('{{count}} audit log entries two years old', { count: Number(d.audit), defaultValue_one: '{{count}} audit log entry two years old' }) : '',
      ].filter(Boolean))
      if (d.kept) return start ? t('Removed what had passed its time: {{things}} ({{kept}} kept by a hold)', { things, kept: d.kept }) : t('removed what had passed its time: {{things}} ({{kept}} kept by a hold)', { things, kept: d.kept })
      return start ? t('Removed what had passed its time: {{things}}', { things }) : t('removed what had passed its time: {{things}}', { things })
    }
    // Instance admin → Storage (0.9.18): a cleanup, and when admins are told and uploads stop
    case 'storage.cleanup': return cleanupWords(d)
    case 'storage.thresholds': return t("set the disk's warning to {{percent}}% or {{warn}} GB, and uploads to stop under {{floor}} GB", { percent: d.warnPercent, warn: d.warnGb, floor: d.floorGb })
    // …and Whose storage it is: the Creator saying the storage is this instance's, so cleaning up can run
    case 'storage.claimed': return t('said the storage is this instance’s, so cleaning up can run')
    // Instance admin → Backups (0.9.18): Back up now, and the nightly backup's settings
    case 'backup.requested': return t('asked for a backup now')
    // A job stopped from its page (0.10.0 F9, W11-9): the disk's, a backup's or the host's
    case 'job.stop': return d.lane === 'storage' ? t('stopped a storage job') : d.lane === 'backup' ? t('stopped a backup job') : d.lane === 'host' ? t('stopped a job on the host')
      : d.lane === 'erasure' ? t('stopped erasing an account') : t('stopped a job')
    // Copies off the machine (0.10.0 F9, W11-9): a server's key read before it's pinned, and the copies' key kept
    case 'backup.offsite.host-key': return t('read the key of the backup server {{host}}', { host: String(d.host) })
    case 'backup.offsite.key-kept': return d.label ? t('said they kept the key for the copies at {{place}}', { place: String(d.label) }) : t('said they kept the key for the copies')
    case 'backup.schedule': return backupScheduleWords(d)
    // …and copies off the machine: where they go (and whether a new key was shown), and turning them off.
    // (English said "kept 1 days": now "kept 1 day")
    case 'backup.offsite': {
      if (d.before && d.before !== d.label) return d.newKey
        ? t('set backups to be copied to {{place}} (they went to {{before}}), kept {{count}} days, with a new key', { place: String(d.label), before: String(d.before), count: Number(d.keepDays), defaultValue_one: 'set backups to be copied to {{place}} (they went to {{before}}), kept {{count}} day, with a new key' })
        : t('set backups to be copied to {{place}} (they went to {{before}}), kept {{count}} days', { place: String(d.label), before: String(d.before), count: Number(d.keepDays), defaultValue_one: 'set backups to be copied to {{place}} (they went to {{before}}), kept {{count}} day' })
      return d.newKey
        ? t('set backups to be copied to {{place}}, kept {{count}} days, with a new key', { place: String(d.label), count: Number(d.keepDays), defaultValue_one: 'set backups to be copied to {{place}}, kept {{count}} day, with a new key' })
        : t('set backups to be copied to {{place}}, kept {{count}} days', { place: String(d.label), count: Number(d.keepDays), defaultValue_one: 'set backups to be copied to {{place}}, kept {{count}} day' })
    }
    case 'backup.offsite.off': return t('stopped copying backups to {{place}}', { place: String(d.label) })
    // The host helper (0.9.18): a restart asked for (the server's own, one service, or every one)
    case 'host.restart.requested': return d.service === 'all' ? t('asked for a restart of every service') : d.service === 'server' ? t('asked for a restart of the server') : t('asked for a restart of {{service}}', { service: String(d.service) })
    // …an update to a newer Slandr asked for (0.9.18), and how it ended
    case 'host.update.requested': return t('asked to update Slandr from {{from}} to {{to}}', { from: String(d.from), to: String(d.to) })
    // …checked on when it went quiet (0.10.0): a ping to the machine, which ends it only if its run is gone
    case 'host.update.checked': return t('checked on an update that had gone quiet')
    case 'host.update.finished': {
      const o = { from: String(d.from), to: String(d.to) }
      // (0.10.0) an end the helper wrote that a restore had taken out of the database, recorded again
      if (d.restored) return d.outcome === 'updated' ? t('an update from {{from}} to {{to}} had finished before the database was restored from a backup; recorded again', o)
        : t('an update from {{from}} to {{to}} had ended unfinished before the database was restored from a backup; recorded again', o)
      return d.outcome === 'updated' ? t('updated Slandr from {{from}} to {{to}}', o)
        : d.outcome === 'rolled-back' ? t('tried to update Slandr from {{from}} to {{to}}; it went back to {{from}} by itself', o)
          : d.outcome === 'unchanged' ? t('tried to update Slandr from {{from}} to {{to}}; nothing changed', o)
            : d.outcome === 'unknown' ? t('tried to update Slandr from {{from}} to {{to}}; it was cut off partway', o)
              : t('tried to update Slandr from {{from}} to {{to}}; it got stuck partway', o)
    }
    // …and a domain of your own (0.9.18): the move from the temporary address asked for, and how it ended
    case 'host.domain.requested': return t('asked to move the instance from {{from}} to {{to}}', { from: String(d.from), to: String(d.to) })
    case 'host.domain.changed': return t('moved the instance from {{from}} to {{to}}', { from: String(d.from), to: String(d.to) })
    case 'host.domain.failed': {
      const o = { from: String(d.from), to: String(d.to) }
      return d.outcome === 'rolled-back' ? t('tried to move the instance to {{to}}; it went back to {{from}} by itself', o)
        : d.outcome === 'unchanged' ? t('tried to move the instance to {{to}}; nothing changed', o)
          : d.outcome === 'unknown' ? t('tried to move the instance to {{to}}; it was cut off partway', o)
            : t('tried to move the instance to {{to}}; it got stuck partway', o)
    }
    case 'backup.offsite.key': return d.oldKeyRemoved === false ? t('made a new key for the copies at {{place}} (the old one couldn’t be removed)', { place: String(d.label) }) : t('made a new key for the copies at {{place}}', { place: String(d.label) })
    // (An entry with no setting in it said nothing; now that the settings changed)
    case 'instance.settings': return andList(Object.entries(d).filter(([k]) => k !== 'actorName').map(([k, v]) => settingWords(k, v))) || t('changed the instance’s settings')
    case 'email.update': {
      // Since 0.9.13 with the port, the encryption, who it signs in as, whether the password was entered again, and where mail went before
      if (!d.host) return t('changed the email settings')
      // Only the name in Send as (0.9.13): the server, port, encryption, username and address as they were
      if (d.fromWas && !d.hostWas && !d.portWas && !d.encryptionWas && !('usernameWas' in d) && d.password !== 'replaced') return t('changed the name email is sent as to {{name}}', { name: d.from })
      // The server, how it's locked and how it's signed in to, listed as the language lists a name and its states
      const parts = [
        d.port ? t('{{host}} on port {{port}}', { host: d.host, port: d.port }) : String(d.host),
        d.encryption === 'starttls' ? STARTTLS : d.encryption === 'tls' ? TLS : d.encryption === 'none' ? t('no encryption') : '',
        d.username ? (d.password === 'kept' ? t('signing in as {{username}} with the saved password', { username: d.username }) : t('signing in as {{username}} with a new password', { username: d.username }))
          : d.password === 'none' ? t('with no sign-in') : '',
      ].filter(Boolean)
      return d.hostWas ? t('changed the email settings: {{settings}} (it was {{was}})', { settings: labelList(parts), was: d.hostWas }) : t('changed the email settings: {{settings}}', { settings: labelList(parts) })
    }
    case 'email.off': return d.host ? t('turned email off ({{host}})', { host: d.host }) : t('turned email off')
    // The mail path (0.9.13): a new server waits for the Creator
    case 'email.proposed': return d.replaced
      ? t('proposed a new mail server ({{host}}) in place of the one {{name}} proposed; it waits for the Creator', { host: d.host, name: d.replaced })
      : t('proposed a new mail server ({{host}}), which waits for the Creator', { host: d.host })
    case 'email.proposal-approved': return t('approved the mail server {{name}} proposed ({{host}})', { name: d.name ?? who, host: d.host })
    case 'email.proposal-refused': return t('refused the mail server {{name}} proposed ({{host}})', { name: d.name ?? who, host: d.host })
    case 'email.proposal-withdrawn': return t('withdrew the mail server they proposed ({{host}})', { host: d.host })
    // (A sentence of its own in both columns, as it was)
    case 'email.proposal-expired': return d.name ?? name ? t('The mail server {{name}} proposed ({{host}}) waited 30 days and was dropped', { name: d.name ?? name, host: d.host }) : t('The mail server someone proposed ({{host}}) waited 30 days and was dropped', { host: d.host })
    // The front page (About until 0.9.18; the action keeps its name)
    case 'about.update':
      if (d.acceptAgain) return d.changeNote ? t('changed the front page and asked everyone to accept it again (“{{note}}”)', { note: d.changeNote }) : t('changed the front page and asked everyone to accept it again')
      if (d.letEveryoneKnow) return d.changeNote ? t('changed the front page and let everyone know (“{{note}}”)', { note: d.changeNote }) : t('changed the front page and let everyone know')
      return t('edited the front page')
    // The privacy notice (1.0.0)
    case 'privacy.update': return d.empty ? t('took the privacy notice down') : t('edited the privacy notice')
    case 'front.search': return t('changed how the front page shows in search')
    case 'front.language': return languageWords(d)
    // A group invite (0.10.0 k4c5): a server's is in its log only when ticked; an instance invite's details say whether
    case 'invite.create': return d.forGroup
      ? (e.server ? t('made a group invite for {{count, number}} people ({{code}})', { count: Number(d.maxUses), code: d.code, defaultValue_one: 'made a group invite for {{count, number}} person ({{code}})' })
        : d.grantsHost ? t('made a group instance invite that makes a Host ({{code}})', { code: d.code }) : t('made a group instance invite ({{code}})', { code: d.code }))
      : d.grantsHost ? t('created an instance invite that makes a Host ({{code}})', { code: d.code }) : t('created an instance invite ({{code}})', { code: d.code })
    case 'invite.revoke': return t('revoked an invite ({{code}})', { code: d.code })
    // A server's link that never expires (0.9.10, Server settings → Invites): its word, and taking it away
    case 'invite.vanity': return d.was ? t('set the server’s link that never expires to “{{word}}” (it was “{{was}}”)', { word: d.slug, was: d.was }) : t('set the server’s link that never expires to “{{word}}”', { word: d.slug })
    case 'invite.vanity.remove': return t('removed the server’s link that never expires (“{{word}}”)', { word: d.slug })
    case 'bot.create': return t('made the bot {{name}}', { name: d.name })
    case 'bot.delete': return t('deleted the bot {{name}}', { name: d.name })
    case 'bot.token': return t('made a token for the bot {{name}} ({{prefix}}…)', { name: d.name, prefix: d.prefix })
    // A bot setting its own About by its token (0.9.19: a line on what it reads, say)
    case 'bot.about': return d.bio ? t('set its own About: “{{about}}”', { about: String(d.bio) }) : t('cleared its own About')
    case 'bot.token-revoke': return t('revoked a token of the bot {{name}} ({{prefix}}…)', { name: d.name, prefix: d.prefix })
    case 'bot.add': return Array.isArray(d.roles) && d.roles.length ? t('added the bot {{name}} to “{{server}}” as {{roles}}', { name: d.name, server: d.server, roles: andList(d.roles) }) : t('added the bot {{name}} to “{{server}}”', { name: d.name, server: d.server })
    case 'bot.remove': return t('removed the bot {{name}} from “{{server}}”', { name: d.name, server: d.server })
    case 'webhook.create': return t('made the webhook {{name}} in {{channel}}', { name: d.name, channel: ch(d.channel) })
    case 'webhook.reset': return t('reset the URL of the webhook {{name}} in {{channel}}', { name: d.name, channel: ch(d.channel) })
    case 'webhook.delete': return t('deleted the webhook {{name}} from {{channel}}', { name: d.name, channel: ch(d.channel) })
    // (0.10.0 F9, W11-9) its name and its picture
    case 'webhook.rename': return t('renamed the webhook {{from}} in {{channel}} to {{to}}', { from: d.from, to: d.to, channel: ch(d.channel) })
    case 'webhook.picture': return d.removed ? t('removed the picture of the webhook {{name}} in {{channel}}', { name: d.name, channel: ch(d.channel) }) : t('changed the picture of the webhook {{name}} in {{channel}}', { name: d.name, channel: ch(d.channel) })
    // Outgoing webhooks (0.9.11): Slandr calling an address of the server's when things happen
    case 'outgoing_webhook.create': return t('made the outgoing webhook “{{name}}”', { name: d.name })
    case 'outgoing_webhook.update': return d.enabled === false ? t('turned off the outgoing webhook “{{name}}”', { name: d.name })
      : d.enabled === true ? t('turned on the outgoing webhook “{{name}}”', { name: d.name })
        : d.url ? t('changed the address of the outgoing webhook “{{name}}”', { name: d.name }) : t('changed the outgoing webhook “{{name}}”', { name: d.name })
    case 'outgoing_webhook.secret': return t('made a new secret for the outgoing webhook “{{name}}”', { name: d.name })
    case 'outgoing_webhook.delete': return t('deleted the outgoing webhook “{{name}}”', { name: d.name })
    case 'server.create': return t('created the server “{{server}}”', { server: d.server })
    // Server settings → Export (0.9.2) and an archive or a Discord server brought in (0.9.10)
    case 'server.export': return d.files ? t('asked for an archive of the server, with its files') : t('asked for an archive of the server, without files')
    // …and one stopped or deleted, and an import stopped or cleared (0.10.0 F9, W11-9)
    case 'server.export-delete': return d.stopped ? t('stopped the archive of the server being made') : t('deleted the archive of the server')
    case 'server.import-delete':
      if (d.stopped) return d.name ? t('stopped importing “{{name}}”; what it had made was removed', { name: d.name }) : t('stopped an import; what it had made was removed')
      return d.name ? t('cleared the import of “{{name}}”', { name: d.name }) : t('cleared an import')
    case 'server.import': return d.kind === 'discord' ? t('brought the server in from Discord') : t('imported the server from {{from}}: {{count, number}} messages', { from: String(d.from), count: Number(d.messages ?? 0), defaultValue_one: 'imported the server from {{from}}: {{count, number}} message' })
    case 'server.public.ask': return t('asked for “{{server}}” to be public', { server: d.server })
    case 'server.public.on': return t('made “{{server}}” public', { server: d.server })
    case 'server.search': return d.hidden === true ? t('kept “{{server}}” out of search engines', { server: d.server }) : d.hidden === false ? t('let search engines list “{{server}}” again', { server: d.server }) : t('changed how “{{server}}” shows in search', { server: d.server })
    case 'server.public.off': return t('made “{{server}}” private again', { server: d.server })
    case 'server.public.approve': return t('approved “{{server}}” going public', { server: d.server })
    case 'server.public.decline': return d.note ? t('declined “{{server}}” going public (“{{note}}”)', { server: d.server, note: d.note }) : t('declined “{{server}}” going public', { server: d.server })
    case 'server.public.remove': return d.note ? t('took “{{server}}” off the list of public servers (“{{note}}”)', { server: d.server, note: d.note }) : t('took “{{server}}” off the list of public servers', { server: d.server })
    case 'server.public.age-restricted': return d.on ? t('marked “{{server}}” age-restricted', { server: d.server }) : t('took the age-restricted mark off “{{server}}”', { server: d.server })
    // Demo servers (0.9.19), marked on Instance admin → Servers
    case 'server.demo':
      if (d.again) return d.helpChannel ? t('made {{channel}} the help channel of the demo server “{{server}}”', { channel: ch(d.helpChannel), server: d.server }) : t('took the help channel off the demo server “{{server}}”', { server: d.server })
      return d.helpChannel ? t('marked “{{server}}” a demo server, with {{channel}} as its help channel', { server: d.server, channel: ch(d.helpChannel) }) : t('marked “{{server}}” a demo server', { server: d.server })
    case 'server.demo-off': return t('turned off the Demo tag on “{{server}}”', { server: d.server })
    // A public server's tour video (0.9.19)
    case 'server.tour': return d.replaced ? t('replaced the tour video of “{{server}}” ({{length}})', { server: d.server, length: d.length }) : t('added a tour video to “{{server}}” ({{length}})', { server: d.server, length: d.length })
    case 'server.tour-removed': return t('removed the tour video of “{{server}}”', { server: d.server })
    case 'server.rename': return t('renamed the server “{{from}}” to “{{to}}”', { from: d.from, to: d.to })
    // A server's pictures (0.10.0 F9, W11-9): its icon, its banner and its picture for search and sharing
    case 'server.icon': return t('changed the server’s icon')
    case 'server.banner': return d.removed ? t('removed the server’s banner') : t('changed the server’s banner')
    case 'server.search-image': return d.removed ? t('removed the server’s picture for search and sharing') : t('changed the server’s picture for search and sharing')
    case 'server.delete': return admin ? t('deleted the server “{{server}}” as an instance Admin', { server: d.server }) : t('deleted the server “{{server}}”', { server: d.server })
    case 'server.transfer': return d.from ? t('took over “{{server}}” from {{name}}', { server: d.server, name: d.from }) : t('took over “{{server}}” from its last Principal', { server: d.server })
    // …and a transfer offered, withdrawn and turned down (0.10.0 F9, W11-9)
    case 'server.transfer-offer': return t('offered “{{server}}” to {{name}}', { server: d.server, name: d.to ?? who })
    case 'server.transfer-cancel': return t('withdrew the offer of “{{server}}” to {{name}}', { server: d.server, name: d.to ?? who })
    case 'server.transfer-decline': return t('turned down taking over “{{server}}” from {{name}}', { server: d.server, name: d.from ?? who })
    // What the server calls its owner (0.9.20), chosen on Server settings → Roles; null is the default, Principal
    case 'server.owner-title': return d.from && d.to ? t('renamed the owner’s title “{{from}}” to “{{to}}”', { from: d.from, to: d.to })
      : d.to ? t('renamed the owner’s title to “{{to}}”', { to: d.to })
        : t('set the owner’s title back to Principal')
    // …put back to Principal by an instance Admin (0.9.20)
    case 'server.owner-title-reset': return d.from ? t('reset the owner’s title “{{from}}” to Principal as an instance Admin', { from: d.from }) : t('reset the owner’s title to Principal as an instance Admin')
    case 'server.admin-view': return d.mode === 'moderate' ? t('opened the Moderator view') : t('opened the read-only Admin view')
    // Settings an instance Admin locks (0.9.0): on the instance's log, for one server or every one; on each server's
    // log, as an instance Admin; with the reason the Principal sees. A setting by Instance admin's name for it.
    case 'instance.lock': {
      const o = { setting: lockName(d.key), server: d.server, reason: d.reason }
      if (d.server) return d.reason ? t('locked a setting of “{{server}}”: {{setting}}, saying “{{reason}}”', o) : t('locked a setting of “{{server}}”: {{setting}}', o)
      return d.reason ? t('locked a setting of every server: {{setting}}, saying “{{reason}}”', o) : t('locked a setting of every server: {{setting}}', o)
    }
    case 'instance.unlock': return d.server ? t('unlocked a setting of “{{server}}”: {{setting}}', { setting: lockName(d.key), server: d.server }) : t('unlocked a setting of every server: {{setting}}', { setting: lockName(d.key) })
    case 'lock.set': return d.reason
      ? t('locked a setting as an instance Admin: {{setting}}, saying “{{reason}}”', { setting: lockName(d.key), reason: d.reason })
      : t('locked a setting as an instance Admin: {{setting}}', { setting: lockName(d.key) })
    case 'lock.clear': return t('unlocked a setting as an instance Admin: {{setting}}', { setting: lockName(d.key) })
    // An instance Admin's call limits for one server (0.9.18, part seven: Instance admin → Servers)
    case 'instance.server-call-limits': return t('changed the call limits of “{{server}}”', { server: d.server })
    case 'role.create': return t('created the role “{{role}}”', { role: d.role })
    case 'role.rename': return t('renamed the role “{{from}}” to “{{to}}”', { from: d.from, to: d.to })
    case 'role.permissions': return t('changed what the role “{{role}}” can do', { role: d.role })
    case 'role.delete': return t('deleted the role “{{role}}”', { role: d.role })
    // A role's place (0.10.0 F9, W11-9): Up and Down on Server settings → Roles
    case 'role.move': return d.direction === 'down' ? t('moved the role “{{role}}” down', { role: d.role }) : t('moved the role “{{role}}” up', { role: d.role })
    case 'role.grant': return t('gave {{name}} the role “{{role}}”', { name: who, role: d.role })
    case 'role.pick': return t('picked the role “{{role}}”', { role: d.role })
    case 'role.drop': return t('dropped the role “{{role}}”', { role: d.role })
    case 'role.pickable': return t('let people pick the role “{{role}}”', { role: d.role })
    case 'role.unpickable': return t('stopped people picking the role “{{role}}”', { role: d.role })
    case 'role.revoke': return t('took the role “{{role}}” away from {{name}}', { name: who, role: d.role })
    case 'role.mentionable': return t('let anyone mention the role “{{role}}”', { role: d.role })
    case 'role.unmentionable': return t('stopped everyone mentioning the role “{{role}}”', { role: d.role })
    case 'channel.permissions': {
      const o = { name: d.name, channel: d.category ? d.channel : ch(d.channel) }
      if (d.kind === 'user') return d.category ? t('changed what {{name}} can do in the category “{{channel}}”', o) : t('changed what {{name}} can do in {{channel}}', o)
      return d.category ? t('changed what the role “{{name}}” can do in the category “{{channel}}”', o) : t('changed what the role “{{name}}” can do in {{channel}}', o)
    }
    case 'channel.sync': return t('synced {{channel}} with its category', { channel: ch(d.channel) })
    case 'page.create': return t('created the page “{{page}}” in {{channel}}', { page: d.page, channel: d.channel })
    case 'page.edit': return d.was ? t('edited the page “{{was}}” in {{channel}}, now “{{page}}”', { was: d.was, page: d.page, channel: d.channel }) : t('edited the page “{{page}}” in {{channel}}', { page: d.page, channel: d.channel })
    case 'page.restore': return t('restored version {{version}} of the page “{{page}}” in {{channel}}', { version: d.version, page: d.page, channel: d.channel })
    case 'page.delete': return t('deleted the page “{{page}}” in {{channel}}', { page: d.page, channel: d.channel })
    case 'message.delete': return admin ? t('deleted {{name}}’s message in {{channel}} as an instance Admin', { name: who, channel: ch(d.channel) }) : t('deleted {{name}}’s message in {{channel}}', { name: who, channel: ch(d.channel) })
    case 'channel.private': return d.isPrivate ? t('made {{channel}} private', { channel: ch(d.channel) }) : t('made {{channel}} public', { channel: ch(d.channel) })
    case 'channel.access-add': return d.kind === 'role' ? t('let the role “{{role}}” into {{channel}}', { role: d.name, channel: ch(d.channel) }) : t('let {{name}} into {{channel}}', { name: d.name, channel: ch(d.channel) })
    case 'channel.access-remove': return d.kind === 'role' ? t('took the role “{{role}}” out of {{channel}}', { role: d.name, channel: ch(d.channel) }) : t('took {{name}} out of {{channel}}', { name: d.name, channel: ch(d.channel) })
    case 'channel.moderator-add': return t('made {{name}} a moderator of {{channel}}', { name: who, channel: ch(d.channel) })
    case 'channel.moderator-remove': return t('stopped {{name}} moderating {{channel}}', { name: who, channel: ch(d.channel) })
    case 'channel.reorder': return t('reordered the channels')
    case 'channel.create': return t('created {{channel}}', { channel: ch(d.channel) })
    case 'channel.rename': return t('renamed {{from}} to {{to}}', { from: ch(d.from), to: ch(d.to) })
    case 'channel.delete': return t('deleted {{channel}}', { channel: ch(d.channel) })
    // One with a lot in it takes a while: the first entry when it was decided, then "deleted", or this when it stopped
    case 'channel.deleting': return t('started deleting {{channel}}', { channel: ch(d.channel) })
    case 'channel.delete-stopped': return t('deleting {{channel}} stopped: its files and {{count}} messages are gone', { channel: ch(d.channel), count: Number(d.count ?? 0), defaultValue_one: 'deleting {{channel}} stopped: its files and {{count}} message are gone' })
    // Forums, threads, stages, events and the soundboard (0.9.11)
    case 'post.lock': return t('locked {{name}}’s post “{{post}}”', { name: who, post: d.post })
    case 'post.unlock': return t('unlocked {{name}}’s post “{{post}}”', { name: who, post: d.post })
    case 'post.close': return t('closed {{name}}’s post “{{post}}”', { name: who, post: d.post })
    case 'post.pin': return t('pinned {{name}}’s post “{{post}}”', { name: who, post: d.post })
    case 'post.rename': return d.post ? t('renamed {{name}}’s post to “{{post}}”', { name: who, post: d.post }) : t('took the title off {{name}}’s post', { name: who })
    // Galleries (0.9.18): pictures marked Sensitive, or not, by a moderator
    case 'message.sensitive': return t('marked {{name}}’s pictures in {{channel}} Sensitive', { name: who, channel: ch(d.channel) })
    case 'message.not-sensitive': return t('took Sensitive off {{name}}’s pictures in {{channel}}', { name: who, channel: ch(d.channel) })
    case 'thread.lock': return e.target ? t('locked a thread {{name}} started', { name: who }) : t('locked a thread in a channel')
    case 'thread.unlock': return e.target ? t('unlocked a thread {{name}} started', { name: who }) : t('unlocked a thread in a channel')
    case 'forum.tag-create': return t('made the forum tag “{{tag}}”', { tag: d.tag })
    case 'forum.tag-delete': return t('deleted the forum tag “{{tag}}”', { tag: d.tag })
    case 'stage.start': return d.topic ? t('started the stage in {{channel}}: “{{topic}}”', { channel: d.channel, topic: d.topic }) : t('started the stage in {{channel}}', { channel: d.channel })
    case 'stage.end': return t('ended the stage in {{channel}}', { channel: d.channel })
    case 'event.create': return t('made the event “{{event}}”', { event: d.event })
    case 'event.cancel': return e.target ? t('cancelled {{name}}’s event “{{event}}”', { name: who, event: d.event }) : t('cancelled the event “{{event}}”', { event: d.event })
    case 'sound.add': return t('added the sound “{{sound}}” to the soundboard', { sound: d.sound })
    case 'sound.remove': return t('removed the sound “{{sound}}” from the soundboard', { sound: d.sound })
    // (English says "emoji" for any number)
    case 'emoji.add-zip': return t('added {{count}} emoji from the zip {{file}}', { count: Number(d.count), file: d.file })
    case 'gif.add-zip': return t('added {{count}} GIFs from the zip {{file}}', { count: Number(d.count), file: d.file, defaultValue_one: 'added {{count}} GIF from the zip {{file}}' })
    case 'sound.add-zip': return t('added {{count}} sounds to the soundboard from the zip {{file}}', { count: Number(d.count), file: d.file, defaultValue_one: 'added {{count}} sound to the soundboard from the zip {{file}}' })
    // A server's own GIFs (0.9.11), one at a time, by the words that describe it
    case 'gif.add': return d.alt ? t('added the GIF “{{alt}}”', { alt: d.alt }) : t('added a GIF')
    case 'gif.remove': return d.alt ? t('removed the GIF “{{alt}}”', { alt: d.alt }) : t('removed a GIF')
    case 'emoji.add': return t('added the emoji :{{name}}:', { name: d.name })
    case 'emoji.rename': return t('renamed the emoji :{{from}}: to :{{to}}:', { from: d.from, to: d.to })
    case 'emoji.remove': return t('removed the emoji :{{name}}:', { name: d.name })
    // (1.0.0: one whose responsible person is gone says so, `why`)
    case 'outgoing_webhook.off': if (d.why === 'answerless') return start ? t('The webhook “{{name}}” was turned off: whoever gave it its address is gone from this server', { name: d.name }) : t('the webhook “{{name}}” was turned off: whoever gave it its address is gone from this server', { name: d.name })
      return start ? t('The webhook “{{name}}” was turned off: every call to it kept failing', { name: d.name }) : t('the webhook “{{name}}” was turned off: every call to it kept failing', { name: d.name })
    default: return unknownAction(e)
  }
}

// Names of ways to lock a mail server's connection, the same in every language
const STARTTLS = 'STARTTLS' // i18n-english: a protocol's name
const TLS = 'TLS' // i18n-english: a protocol's name
