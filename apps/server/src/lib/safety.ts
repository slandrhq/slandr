import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { FILLED_IN_LATER, Permissions, SocketEvents, inEnglish, mentionedIds, reasonInSentence, slowModeFloor, spamRulesOf, tk, type Permission, type PostingLimit, type SpamRules, type Translate } from '@slandr/shared'
import { channels, serverMembers, servers, user } from '../db/index.js'
import { can, type ChannelAccess, type ServerAccess } from './access.js'
import { fileReport } from './reports.js'
import { currentChannelOf, removeFromCall } from './voice.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { judge, type Verdict } from './filters.js'
import { roleIdsOf } from './overrides.js'
import { joinedDuringLockdown } from './raids.js'
import { heldHere } from './evasion.js'
import { userRoom } from '../socket/handlers/presence.js'
import { keptMinimums, locksFor } from './locks.js'
import { wordsFor } from './i18n.js'
import { unlessRedisFails } from './stores.js'

// Keeping servers safe (0.6.0): what stops a message, an edit or a reaction
// in a server. Timeouts (3.49), the new-member wait, slow mode (4.9), word
// filters and spam limits (4.8). Direct messages have none of these.
// Moderators are held to every one of them, like anyone (they were exempt
// from 0.6.0 until 0.9.8), and so is the Principal, but for
// timeouts and the spam limits (see skipsTimeouts). Since 0.9.12 a filter,
// the link rules and the spam limits each skip the roles a server names,
// and nobody else.

/**
 * Moderators and above: the Principal, administrators, and anyone who can delete messages, time out, kick or ban
 * (an instance Admin looking in as a moderator holds those; one looking in read-only doesn't). Who may see the
 * safety pages; it exempts nobody from a limit.
 */
export function isModerator(access: ServerAccess) {
  return access.isOwner || can(access, (Permissions.MANAGE_MESSAGES | Permissions.TIMEOUT_MEMBERS | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS) as Permission)
}

/**
 * Who a timeout doesn't hold, and so who the spam limits don't check (what
 * they do is time someone out): the Principal, whom nobody acts on, and whose
 * timeout nobody could lift (one from before a transfer included). Slow
 * mode, the word filters, the waits and the rules hold the Principal like
 * anyone. An instance Admin looking in isn't a member and has no limits.
 */
export function skipsTimeouts(access: ServerAccess) {
  return access.isOwner || !!access.adminView
}

const slowKey = (channelId: string, userId: string) => `slow:${channelId}:${userId}`
// Edits in a slowed channel (0.10.0): no wait of their own, but a message's edits are counted through each wait:
// EDITS_PER_WAIT of them, so fixing a word or two right after sending always works and a script editing one message
// over and over is held to the channel's pace
export const EDITS_PER_WAIT = 3
const slowEditKey = (messageId: string) => `slow-edit:${messageId}`

/**
 * Whether a member must accept the server's rules before posting there
 * (onboarding, 0.7.3): only while the server asks new members to. Moderators
 * and the Principal too (whoever saves the rules has accepted them).
 */
export function mustAcceptRules(server: { rulesRequired: boolean; rules: string; rulesVersion: number }, accepted: number | null, access: ServerAccess) {
  return server.rulesRequired && server.rules.trim() !== '' && !access.adminView && (accepted ?? -1) < server.rulesVersion
}

/** The same, looked up: for attaching files, which isn't a post yet. */
export async function owesRules(fastify: FastifyInstance, serverId: string, userId: string, access: ServerAccess) {
  const [row] = await fastify.db
    .select({ accepted: serverMembers.rulesAcceptedVersion, rulesRequired: servers.rulesRequired, rules: servers.rules, rulesVersion: servers.rulesVersion })
    .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  return !!row && mustAcceptRules(row, row.accepted, access)
}

/** A length of time as people say it: 10 minutes, 1 hour, 7 days. */
export function spanText(minutes: number, t: Translate = inEnglish) {
  if (minutes % 1440 === 0) return t('{{count}} days', { count: minutes / 1440, defaultValue_one: '{{count}} day' })
  if (minutes % 60 === 0) return t('{{count}} hours', { count: minutes / 60, defaultValue_one: '{{count}} hour' })
  return t('{{count}} minutes', { count: minutes, defaultValue_one: '{{count}} minute' })
}

/** What a check of something about to be posted found: a refusal, or a filter's wish to hold it or to report it once it's posted. */
export interface PostingCheck { limit?: PostingLimit; hold?: Verdict; report?: Verdict }

type Caught = { verdict: Verdict; serverId: string; channelId: string | null; userId: string; content: string; messageId?: string | null; letThrough?: boolean }

/** A report of what a filter or a link rule caught (a filter's word isn't named when the filter is the instance's). */
export async function reportCaught(fastify: FastifyInstance, c: Caught) {
  const v = c.verdict
  await fileReport(fastify, {
    scope: 'server', serverId: c.serverId, kind: v.by === 'links' ? 'link' : 'filter', reason: v.by === 'links' ? 'link-rule' : 'filter',
    channelId: c.channelId, targetUserId: c.userId, messageId: c.messageId ?? null,
    snapshot: {
      content: c.content, pattern: v.instance ? null : v.word, filter: v.name, instance: v.instance, why: v.why ?? null, link: v.link ?? null,
      letThrough: !!c.letThrough, minutes: v.action === 'timeout' ? v.timeoutMinutes : null,
      channelName: c.channelId ? await channelName(fastify, c.channelId) : null, at: new Date().toISOString(),
    },
  })
}

/**
 * What the sender is told when a filter or a link rule refuses something, in their words (`t`, 0.9.20): whole sentences
 * side by side (what happened, why, and what to do). `what` is what couldn't wait: a poll, or anything else ('this').
 */
function refusalText(v: Verdict, p: { server: string; channel: string | null; what: string; until?: Date; cantWait?: boolean }, t: Translate = inEnglish) {
  const values = { instance: instanceName(), server: p.server, channel: p.channel ? `#${p.channel}` : null, word: v.word }
  const poll = p.what === 'a poll'
  let why: string
  if (v.by === 'links') {
    why = v.why === 'scam' ? t('The link is on {{instance}}’s list of scam sites, and {{server}}’s moderators have been told. If the list is wrong, tell them.', values)
      : v.why === 'invite' ? t('{{server}} doesn’t take invites to other servers.', values)
      : v.why === 'channel' ? (p.channel ? t('{{channel}} takes no links.', values) : t('This channel takes no links.'))
      : t('{{server}} doesn’t take links to that site.', values)
  } else if (p.cantWait) {
    why = v.instance
      ? (poll ? t('{{instance}} holds a word in it for a moderator, and a poll can’t wait for one.', values) : t('{{instance}} holds a word in it for a moderator, and this can’t wait for one.', values))
      : (poll ? t('{{server}} holds “{{word}}” for a moderator, and a poll can’t wait for one.', values) : t('{{server}} holds “{{word}}” for a moderator, and this can’t wait for one.', values))
  } else {
    why = v.instance ? t('{{instance}} doesn’t allow a word in it.', values) : t('{{server}} doesn’t allow “{{word}}” here.', values)
  }
  const head = p.until ? t('This wasn’t posted, and you’re timed out for {{length}}.', { length: spanText(v.timeoutMinutes, t) }) : t('This wasn’t posted.')
  return `${head} ${why}${v.by === 'links' && v.why === 'scam' ? '' : p.until ? '' : ` ${t('Change it and send it again.')}`}`
}

/**
 * Carry out what a filter or link rule says about something caught: a
 * refusal (with a timeout and a report where it asks for them), or its
 * wish to hold or to report, handed back for the caller to do once it
 * knows the message. Where nothing can wait (canHold false), a hold is a refusal.
 */
export async function carryOut(fastify: FastifyInstance, c: Caught & { server: string; channel: string | null; canHold: boolean; noTimeout: boolean; what?: string; t?: Translate }): Promise<PostingCheck> {
  const v = c.verdict
  if (v.action === 'report') return { report: v }
  if (v.action === 'hold' && c.canHold) return { hold: v }
  const until = v.action === 'timeout' && !c.noTimeout ? await timeOut(fastify, c.serverId, c.userId, v.timeoutMinutes) : undefined
  if (v.report) await reportCaught(fastify, c)
  // In the words of whoever wrote it (0.9.20): the asker's, else their account's language
  const t = c.t ?? wordsFor((await fastify.db.select({ language: user.language }).from(user).where(eq(user.id, c.userId)).limit(1))[0])
  return {
    limit: {
      code: v.by === 'links' ? 'LINK_RULE' : 'WORD_FILTER', whose: v.instance ? 'instance' : 'server', why: v.why,
      ...(!v.instance && v.word && { word: v.word }), ...(until && { until: until.toISOString(), minutes: v.timeoutMinutes }),
      text: refusalText(v, { server: c.server, channel: c.channel, what: c.what ?? 'this', until, cantWait: v.action === 'hold' }, t),
    },
  }
}

/**
 * Why this person can't post (or edit, or react) here right now, and what
 * the filters and link rules make of what they wrote (0.9.12): refused,
 * held for a moderator (where the caller can hold: a message or a forum
 * post), or let through and reported.
 */
export async function postingCheck(fastify: FastifyInstance, p: {
  userId: string
  access: ChannelAccess
  kind: 'message' | 'edit' | 'react'
  content?: string
  /** What else is written with it: a forum post's title, a poll's answers */
  also?: (string | null | undefined)[]
  canHold?: boolean
  /** What can't wait, in words: "a poll", "an edit" */
  what?: string
  /** The poster's words (0.9.20: the request's or the socket's, as every other refusal in the answer) */
  t?: Translate
  /** An edit's message (0.10.0): slow mode counts a message's edits */
  messageId?: string
}): Promise<PostingCheck> {
  const serverId = p.access.channel.serverId
  if (!serverId || p.access.dm || p.access.adminView) return {}
  const db = fastify.db
  const now = Date.now()
  // Posting paused by an instance Admin (0.9.21): before anything else, for everyone in the server, its Principal, its
  // staff and its bots included (an Admin looking in returned above). Messages, edits, reactions and votes alike.
  const paused = await pausedIn(fastify, serverId)
  if (paused) return { limit: paused }

  const [row] = await db
    .select({
      timedOutUntil: serverMembers.timedOutUntil, joinedAt: serverMembers.joinedAt,
      wait: servers.newMemberWaitMinutes, needsEmail: servers.newMemberNeedsEmail, spamLimits: servers.spamLimits,
      emailVerified: user.emailVerified, isBot: user.isBot, server: servers.name, safetyRules: servers.safetyRules,
      accepted: serverMembers.rulesAcceptedVersion, rulesRequired: servers.rulesRequired, rules: servers.rules, rulesVersion: servers.rulesVersion,
    })
    .from(serverMembers)
    .innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, p.userId)))
    .limit(1)
  if (!row) return {} // an instance Admin looking in, not a member

  // The server's rules first (0.7.3): reading only until they're accepted.
  // A bot (0.8.0) was added by someone with Manage server, who answers for
  // it: no rules to accept and no new-member wait, but timeouts, slow mode
  // and the filters apply.
  if (!row.isBot && mustAcceptRules(row, row.accepted, p.access)) return { limit: { code: 'RULES_NOT_ACCEPTED' } }
  // Timed out: nothing but reading.
  if (!skipsTimeouts(p.access) && row.timedOutUntil && row.timedOutUntil.getTime() > now) return { limit: { code: 'TIMED_OUT', until: row.timedOutUntil.toISOString() } }
  if (p.kind === 'react') return {}
  // Someone who may belong to an account banned here (0.9.18, part four) reads until a moderator answers: messages and
  // edits alike (an edit could carry what a message can't), and before the wait, which would promise a time this hasn't
  if (!row.isBot && (await heldHere(db, serverId, p.userId))) return { limit: { code: 'HELD_MEMBER' } }

  if (p.kind === 'message') {
    // New members read first.
    // (the longer of its own wait and what Safety settings kept on asks, 0.9.21)
    const wait = Math.max(row.wait, (await keptMinimums(db, serverId)).wait)
    const waitEnds = row.joinedAt.getTime() + wait * 60_000
    if (!row.isBot && wait > 0 && waitEnds > now) return { limit: { code: 'NEW_MEMBER', until: new Date(waitEnds).toISOString() } }
    if (row.needsEmail && !row.emailVerified && (await getInstanceSettings(db)).emailEnabled) return { limit: { code: 'NEW_MEMBER_EMAIL' } }
    // A lockdown holds the messages of whoever joined during its raid alert, as the wait does, until it lifts (0.9.18, part seven)
    if (!row.isBot && (await joinedDuringLockdown(db, serverId, p.userId))) return { limit: { code: 'LOCKDOWN' } }

    // Slow mode: the time left since their last message here.
    // (Redis that can't say lets the message through, F7: below, a slow mode or spam rule that can't count is off meanwhile)
    const left = await unlessRedisFails(fastify.log, 'reading slow mode', () => fastify.redis.pttl(slowKey(p.access.channel.id, p.userId)), 0)
    if (left > 0) return { limit: { code: 'SLOW_MODE', seconds: Math.ceil(left / 1000), until: new Date(now + left).toISOString() } }
  }
  // Slow mode and edits (0.10.0): until then a script could edit a message as fast as it liked in a slowed channel, and
  // every edit reaches everyone in it. A message's edits are counted through the wait (EDITS_PER_WAIT), never the
  // message's own wait, so an honest typo fix right after sending always goes.
  if (p.kind === 'edit' && p.messageId) {
    const [[, n], [, left]] = await unlessRedisFails(fastify.log, 'reading slow mode', async () => (await fastify.redis.multi().get(slowEditKey(p.messageId!)).pttl(slowEditKey(p.messageId!)).exec()) as [[null, string | null], [null, number]], [[null, null], [null, 0]] as [[null, string | null], [null, number]])
    if (Number(n ?? 0) >= EDITS_PER_WAIT && left > 0) return { limit: { code: 'SLOW_MODE', edit: true, seconds: Math.ceil(left / 1000), until: new Date(now + left).toISOString() } }
  }

  // Filters and link rules read everything written: the message, and a title or a poll's answers with it.
  const content = p.content ?? ''
  const texts = [content, ...(p.also ?? [])]
  let wish: PostingCheck = {}
  const verdict = await judge(fastify, { serverId, channelId: p.access.channel.id, userId: p.userId, texts, rules: row.safetyRules })
  if (verdict) {
    wish = await carryOut(fastify, {
      verdict, serverId, channelId: p.access.channel.id, userId: p.userId, content: texts.filter(Boolean).join('\n'), server: row.server,
      channel: await channelName(fastify, p.access.channel.id), canHold: !!p.canHold, noTimeout: skipsTimeouts(p.access), what: p.what, t: p.t,
    })
    if (wish.limit) return wish
  }

  const spam = spamRulesOf(row.safetyRules)
  // (an edit of a message has its own (0.10.0): a burst of edits apart from messages', and the mentions; a page's save none)
  if ((p.kind === 'message' || (p.kind === 'edit' && p.content !== undefined)) && row.spamLimits && !skipsTimeouts(p.access) && !(spam.exemptRoleIds.length && [...await roleIdsOf(db, p.userId, serverId)].some((id) => spam.exemptRoleIds.includes(id)))) {
    const tooMuch = p.kind === 'edit' ? await editsTripped(fastify, serverId, p.userId, content, spam) : await spamTripped(fastify, serverId, p.userId, content, spam)
    if (tooMuch) {
      const until = await timeOut(fastify, serverId, p.userId, spam.timeoutMinutes)
      if (spam.report) {
        await fileReport(fastify, {
          scope: 'server', serverId, kind: 'spam', reason: 'spam-limit', channelId: p.access.channel.id, targetUserId: p.userId,
          snapshot: { content, why: tooMuch, channelName: await channelName(fastify, p.access.channel.id), at: new Date().toISOString(), minutes: spam.timeoutMinutes },
        })
      }
      return { limit: { code: 'SPAM_LIMIT', until: until.toISOString(), minutes: spam.timeoutMinutes } }
    }
  }
  return wish
}

/**
 * Whether an instance Admin paused posting in a server (0.9.21, the `posting` lock): the refusal, with the Admin's
 * reason, or null. For whatever posts without a member's access (a webhook) and for the routes that check it
 * themselves (events, a held message let through); postingCheck asks it first for the rest.
 */
export async function pausedIn(fastify: FastifyInstance, serverId: string): Promise<PostingLimit | null> {
  const lock = (await locksFor(fastify.db, serverId)).posting
  return lock ? { code: 'PAUSED', reason: lock.reason } : null
}

/** The same, said in `t`'s words: the sentence a route answers 409 PAUSED with, or null. */
export async function pausedWords(fastify: FastifyInstance, serverId: string, t: Translate) {
  const paused = await pausedIn(fastify, serverId)
  return paused ? limitMessage(paused, '', t) : null
}

/**
 * The same, where nothing can be held and there is no message to report
 * once posted (an edit, a forward, a page): the refusal, or null. What a
 * filter lets through and reports is reported here, as it was written.
 */
export async function postingLimit(fastify: FastifyInstance, p: Parameters<typeof postingCheck>[1]): Promise<PostingLimit | null> {
  const found = await postingCheck(fastify, { ...p, canHold: false })
  if (found.report && p.access.channel.serverId) {
    await reportCaught(fastify, { verdict: found.report, serverId: p.access.channel.serverId, channelId: p.access.channel.id, userId: p.userId, content: [p.content, ...(p.also ?? [])].filter(Boolean).join('\n'), letThrough: true })
  }
  return found.limit ?? null
}

/**
 * A name, a title or anything else short that isn't a message, written in
 * a server (0.9.12): a nickname, a forum post's new title, an event's
 * name, a sound's. The filters read it; nothing here can wait for a
 * moderator, so a holding filter refuses it. Returns what to tell the
 * person, or null when it may be used.
 */
/**
 * What a name-like text is, for nameRefusal's whole sentences (0.9.20): each kind its own, so a translation can say
 * "this name" and "a moderator" the way its language does. (A server's name that can't be read: "this server", whose
 * sentences are said with it as the server's name.)
 */
export type NamedThing = keyof typeof NAME_REFUSALS
const NAME_REFUSALS = {
  name: {
    held: tk('This name can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This name can’t be used: {{instance}} holds a word in it for a moderator, and this name can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This name can’t be used: {{server}} holds “{{word}}” for a moderator, and this name can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This name can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This name can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  description: {
    held: tk('This description can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This description can’t be used: {{instance}} holds a word in it for a moderator, and this description can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This description can’t be used: {{server}} holds “{{word}}” for a moderator, and this description can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This description can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This description can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  altText: {
    held: tk('This alt text can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This alt text can’t be used: {{instance}} holds a word in it for a moderator, and this alt text can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This alt text can’t be used: {{server}} holds “{{word}}” for a moderator, and this alt text can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This alt text can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This alt text can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  event: {
    held: tk('This event can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This event can’t be used: {{instance}} holds a word in it for a moderator, and this event can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This event can’t be used: {{server}} holds “{{word}}” for a moderator, and this event can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This event can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This event can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  title: {
    held: tk('This title can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This title can’t be used: {{instance}} holds a word in it for a moderator, and this title can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This title can’t be used: {{server}} holds “{{word}}” for a moderator, and this title can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This title can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This title can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  profile: {
    held: tk('This profile can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This profile can’t be used: {{instance}} holds a word in it for a moderator, and this profile can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This profile can’t be used: {{server}} holds “{{word}}” for a moderator, and this profile can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This profile can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This profile can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  nickname: {
    held: tk('This nickname can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This nickname can’t be used: {{instance}} holds a word in it for a moderator, and this nickname can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This nickname can’t be used: {{server}} holds “{{word}}” for a moderator, and this nickname can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This nickname can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This nickname can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  banner: {
    held: tk('This banner’s text can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This banner’s text can’t be used: {{instance}} holds a word in it for a moderator, and a banner can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This banner’s text can’t be used: {{server}} holds “{{word}}” for a moderator, and a banner can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This banner’s text can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This banner’s text can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
  page: {
    held: tk('This page can’t be used yet: a moderator looks at your account first.'),
    holdInstance: tk('This page can’t be used: {{instance}} holds a word in it for a moderator, and this page can’t wait for one.', FILLED_IN_LATER),
    holdServer: tk('This page can’t be used: {{server}} holds “{{word}}” for a moderator, and this page can’t wait for one.', FILLED_IN_LATER),
    refuseInstance: tk('This page can’t be used: {{instance}} doesn’t allow a word in it.', FILLED_IN_LATER),
    refuseServer: tk('This page can’t be used: {{server}} doesn’t allow “{{word}}”.', FILLED_IN_LATER),
  },
}

export async function nameRefusal(fastify: FastifyInstance, p: { serverId: string; channelId?: string | null; userId: string; texts: (string | null | undefined)[]; what: NamedThing; t?: Translate }): Promise<string | null> {
  const t = p.t ?? inEnglish
  const words = NAME_REFUSALS[p.what]
  // Held as maybe someone banned here (0.9.18, part four): no nickname, profile, page, title, event or name until a moderator answers
  if (await heldHere(fastify.db, p.serverId, p.userId)) return t(words.held)
  const verdict = await judge(fastify, { serverId: p.serverId, channelId: p.channelId ?? null, userId: p.userId, texts: p.texts })
  if (!verdict) return null
  const content = p.texts.filter(Boolean).join('\n')
  const caught = { verdict, serverId: p.serverId, channelId: p.channelId ?? null, userId: p.userId, content }
  if (verdict.action === 'report') {
    await reportCaught(fastify, { ...caught, letThrough: true })
    return null
  }
  const [s] = await fastify.db.select({ name: servers.name, ownerId: servers.ownerId }).from(servers).where(eq(servers.id, p.serverId)).limit(1)
  const server = s?.name ?? t('This server')
  // Timing someone out for a name only where they are a member the timeout can hold.
  const [member] = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, p.serverId), eq(serverMembers.userId, p.userId))).limit(1)
  if (verdict.action === 'timeout' && member && s?.ownerId !== p.userId) await timeOut(fastify, p.serverId, p.userId, verdict.timeoutMinutes)
  if (verdict.report) await reportCaught(fastify, caught)
  const instance = instanceName()
  if (verdict.action === 'hold') return verdict.instance ? t(words.holdInstance, { instance }) : t(words.holdServer, { server, word: verdict.word })
  return verdict.instance ? t(words.refuseInstance, { instance }) : t(words.refuseServer, { server, word: verdict.word })
}

/** Whether a filter would refuse a name, with nothing done about it: for many names at once (a zip of emoji), where each refused one is only left out. */
export async function nameCaught(fastify: FastifyInstance, p: { serverId: string; userId: string; texts: (string | null | undefined)[] }) {
  const verdict = await judge(fastify, { serverId: p.serverId, channelId: null, userId: p.userId, texts: p.texts })
  return !!verdict && verdict.action !== 'report'
}

/**
 * Starts slow mode's wait after someone posts: the channel's own, or an instance Admin's floor where that's longer
 * (0.9.21, the `slowMode` lock), with the same exemptions (an Admin looking in, DMs).
 */
export async function posted(fastify: FastifyInstance, access: ChannelAccess, userId: string, { edited }: { edited?: string } = {}) {
  if (!access.channel.serverId || access.dm || access.adminView) return
  const [ch] = await fastify.db.select({ slow: channels.slowModeSeconds, type: channels.type }).from(channels).where(eq(channels.id, access.channel.id)).limit(1)
  if (!ch) return
  const wait = Math.max(ch.slow, SLOWED_TYPES.has(ch.type) ? slowModeFloor(await locksFor(fastify.db, access.channel.serverId)) : 0)
  if (!wait) return
  // (after the message is in: a wait Redis can't start isn't the message's failure, F7)
  await unlessRedisFails(fastify.log, 'starting slow mode', async () => {
    if (edited) await fastify.redis.multi().incr(slowEditKey(edited)).expire(slowEditKey(edited), wait, 'NX').exec()
    else await fastify.redis.set(slowKey(access.channel.id, userId), '1', 'EX', wait)
  }, undefined)
}

/** The same after an edit of a message (0.10.0): one of its EDITS_PER_WAIT counted, through the channel's wait. */
export const edited = (fastify: FastifyInstance, access: ChannelAccess, userId: string, messageId: string) => posted(fastify, access, userId, { edited: messageId })

/** The channels slow mode holds, and so a slow mode floor (0.9.21): where messages are posted (a page's discussion isn't). */
export const SLOWED_TYPES = new Set(['text', 'forum'])

/** A wait in seconds as people say it: 30 seconds, 1 minute, 1 hour (a slow mode floor's, 0.9.21). */
export function secondsText(seconds: number, t: Translate = inEnglish) {
  return seconds < 60 ? t('{{count}} seconds', { count: seconds, defaultValue_one: '{{count}} second' }) : spanText(seconds / 60, t)
}

/** One more in a spam count, and the count: 0 (nothing tripped) when Redis can't count (0.10.0, F7, S47) */
const countSpam = (fastify: FastifyInstance, key: string, seconds: number) => unlessRedisFails(fastify.log, 'counting a spam rule', async () =>
  ((await fastify.redis.multi().incr(key).expire(key, seconds, 'NX').exec()) as [[null, number], unknown])[0][1], 0)

/** Which spam limit this message trips, if any: a burst, a repeat, or too many mentions. The numbers are the server's own (0.9.12). */
async function spamTripped(fastify: FastifyInstance, serverId: string, userId: string, content: string, spam: SpamRules) {
  const burstKey = `spam:burst:${serverId}:${userId}`
  const burst = await countSpam(fastify, burstKey, spam.burstSeconds)
  if (burst > spam.burstMax) return 'burst'
  const text = content.trim().toLowerCase()
  if (text) {
    const repeatKey = `spam:repeat:${serverId}:${userId}:${createHash('sha256').update(text).digest('base64url')}`
    const repeats = await countSpam(fastify, repeatKey, spam.repeatSeconds)
    if (repeats > spam.repeatMax) return 'repeat'
  }
  if (mentionedIds(content).length >= spam.mentions) return 'mentions'
  return null
}

/**
 * The same for an edit (0.10.0): edits are a burst of their own, never counted with messages, so five quick messages and
 * two typo fixes are five and two. Twice the messages' burst, at least ten, in its time; and the mentions. (No repeat
 * rule: putting a word back as it was is an edit to the same words.)
 */
export const editBurstMax = (spam: SpamRules) => Math.max(10, spam.burstMax * 2)
async function editsTripped(fastify: FastifyInstance, serverId: string, userId: string, content: string, spam: SpamRules) {
  const burstKey = `spam:edits:${serverId}:${userId}`
  const burst = await countSpam(fastify, burstKey, spam.burstSeconds)
  if (burst > editBurstMax(spam)) return 'burst'
  if (mentionedIds(content).length >= spam.mentions) return 'mentions'
  return null
}

async function channelName(fastify: FastifyInstance, channelId: string) {
  const [ch] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
  return ch?.name ?? null
}

/**
 * Time someone out in a server: reading only, until then. They leave any
 * call there, and their open tabs are told. Returns when it ends.
 */
export async function timeOut(fastify: FastifyInstance, serverId: string, userId: string, minutes: number) {
  const until = new Date(Date.now() + minutes * 60_000)
  await fastify.db.update(serverMembers).set({ timedOutUntil: until }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
  fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVER_SAFETY, { serverId, timedOutUntil: until.toISOString() })
  // Out of any call in this server: timed-out people don't talk.
  const channelId = await currentChannelOf(fastify, userId)
  if (channelId) {
    const [ch] = await fastify.db.select({ serverId: channels.serverId, name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
    if (ch?.serverId === serverId) await removeFromCall(fastify, channelId, userId, { action: 'removed', serverId, channelId, channelName: ch.name, by: null })
  }
  return until
}

/** Lift a timeout early. */
export async function liftTimeout(fastify: FastifyInstance, serverId: string, userId: string) {
  await fastify.db.update(serverMembers).set({ timedOutUntil: null }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
  fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVER_SAFETY, { serverId, timedOutUntil: null })
}

/** Whether someone is timed out in a server now (joining calls checks this). */
export async function timedOutIn(fastify: FastifyInstance, serverId: string, userId: string) {
  const [row] = await fastify.db.select({ until: serverMembers.timedOutUntil }).from(serverMembers)
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  return !!row?.until && row.until.getTime() > Date.now()
}

/** What the composer says, for each limit (3.48). A filter's or a link rule's refusal brings its own sentence. */
/** What a posting limit says, in the poster's words (`t`, 0.9.20); a module's own text as it wrote it */
export function limitMessage(limit: PostingLimit, channel: string, t: Translate = inEnglish) {
  if (limit.text) return limit.text
  switch (limit.code) {
    case 'TIMED_OUT': return t('You’re timed out here. You can still read.')
    case 'NEW_MEMBER': return t('New members read for a while before posting.')
    case 'NEW_MEMBER_EMAIL': return t('Confirm your email before posting here.')
    case 'SLOW_MODE': return limit.edit
      ? t('Slow mode: you can edit again in {{count}} seconds.', { count: limit.seconds, defaultValue_one: 'Slow mode: you can edit again in {{count}} second.' })
      : t('Slow mode: you can send again in {{count}} seconds.', { count: limit.seconds, defaultValue_one: 'Slow mode: you can send again in {{count}} second.' })
    case 'WORD_FILTER': return t('This message has words {{channel}} doesn’t allow. Edit it and send again.', { channel: `#${channel}` })
    case 'LINK_RULE': return t('This message has a link {{channel}} doesn’t take. Edit it and send again.', { channel: `#${channel}` })
    case 'SPAM_LIMIT': return t('Slow down: that was a lot at once. You’re timed out for {{length}}, and the moderators were told.', { length: spanText(limit.minutes ?? 10, t) })
    case 'RULES_NOT_ACCEPTED': return t('Accept this server’s rules to post here.')
    case 'LOCKDOWN': return t('This server is locked down after a burst of new members, and you joined during it. You can post when the lockdown lifts.')
    case 'HELD_MEMBER': return t('A moderator looks at your account before you post here. You can read meanwhile, and post once they let you in.')
    case 'PAUSED': return reasonInSentence(limit.reason) ? t('Posting is paused by an instance Admin: {{reason}}.', { reason: reasonInSentence(limit.reason) }) : t('Posting is paused by an instance Admin.')
  }
}
