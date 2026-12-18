import { Link } from 'react-router-dom'
import type { ReactNode } from 'react'
import type { EarnedConditions, EarnedProgress, HostFacts, HostHow, HostMadeView } from '@slandr/shared'
import i18n from 'i18next'
import { tk } from '@slandr/shared'
import { andList, shape, shortDate, shortDateYear, unitWords } from './clock'
import { newerThanThisApp } from './known'

/**
 * How the Host role spreads (0.9.20): the words the app says about it, in one place. Earned automatically's conditions
 * (the Admin's settings, a person's progress, the queue's facts), how someone became a Host, a day.
 *
 * Plain functions, read while a component draws: they translate with the app's i18next itself (`t` below), and a length
 * of time is lib/clock's unitWords, a value inside the sentence ("Here {{length}}").
 */
const t = i18n.t.bind(i18n)

/** "Mar 4", or "Mar 4, 2028" when it isn't this year. */
export function dayWord(iso: string) {
  return new Date(iso).getFullYear() === new Date().getFullYear() ? shortDate(iso) : shortDateYear(iso)
}

/** The 1st of next month, when host invites come again: counted by the calendar month in UTC, so said in UTC ("Feb 1"). */
export function monthStartWord(iso: string) {
  return monthStart(iso)
}
const monthStart = shape({ month: 'short', day: 'numeric', timeZone: 'UTC' })

/** A length of time in the words people use: "9 days", "2 months", "11 months", "2 years" (never "1 months"). */
export function lengthWords(days: number) {
  if (days < 1) return t('a day')
  if (days < 60) return unitWords(days, 'day')
  // 60 days is "2 months": months to the nearest, as people round them
  if (days < 730) return unitWords(Math.round(days / 30.44), 'month')
  return unitWords(Math.floor(days / 365), 'year')
}

/** "1 day", "9 days" */
const daysWords = (n: number) => unitWords(n, 'day')

/** A condition as the Admin set it ("Account at least 60 days old"). */
export function conditionLabel(key: EarnedProgress['key'], days: number | null) {
  switch (key) {
    // (English says "days" whatever the number: one English for both of a count's forms, the translations their own)
    case 'age': return t('Account at least {{count}} days old', { count: days ?? 0 })
    case 'email': return t('Email confirmed')
    case 'twoStep': return t('Two-step sign-in on')
    case 'clean': return t('No ban, timeout or held message removed in the last {{count}} days', { count: days ?? 0 })
    case 'member': return t('A member of a server for at least {{count}} days', { count: days ?? 0 })
    // A condition newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20): its key
    default: return String(newerThanThisApp(key))
  }
}

/** What's left of one condition for the person themselves, or null when it holds. */
export function conditionHint(p: EarnedProgress): ReactNode {
  if (p.ok) return null
  switch (p.key) {
    case 'age': return p.on ? t('Yours is {{length}} old: {{date}}.', { length: daysWords(p.have ?? 0), date: dayWord(p.on) }) : t('Yours is {{length}} old.', { length: daysWords(p.have ?? 0) })
    case 'email': return <Link to="/settings/profile" className="font-semibold text-accent">{t('Confirm it from Profile')}</Link>
    case 'twoStep': return <Link to="/settings/security" className="font-semibold text-accent">{t('Turn it on in Security')}</Link>
    case 'clean': return !p.on ? null : p.have ? t('The last was {{length}} ago: {{date}}.', { length: daysWords(p.have), date: dayWord(p.on) }) : t('The last was today: {{date}}.', { date: dayWord(p.on) })
    case 'member': return p.have === null ? t('You’re not in a server yet.') : p.on ? t('Your longest is {{length}}: {{date}}.', { length: daysWords(p.have), date: dayWord(p.on) }) : t('Your longest is {{length}}.', { length: daysWords(p.have) })
  }
}

/** The queue's facts (what Earned would check), as short lines, ticked or not. */
export function factLines(facts: HostFacts): { ok: boolean; text: string }[] {
  return facts.conditions.map((c) => {
    switch (c.key) {
      case 'age': return { ok: c.ok, text: t('Here {{length}}', { length: lengthWords(c.have ?? 0) }) }
      case 'email': return { ok: c.ok, text: c.ok ? t('Email confirmed') : t('Email not confirmed') }
      case 'twoStep': return { ok: c.ok, text: c.ok ? t('Two-step sign-in on') : t('Two-step sign-in off') }
      case 'clean': return { ok: c.ok, text: c.have === null ? t('No bans or timeouts') : c.ok ? t('Nothing in {{length}}', { length: lengthWords(c.days ?? 0) }) : t('A ban, timeout or removal {{length}} ago', { length: lengthWords(c.have) }) }
      case 'member': return { ok: c.ok, text: facts.servers === 0 ? t('In no servers') : t('In {{count}} servers, the longest {{length}}', { count: facts.servers, length: lengthWords(c.have ?? 0), defaultValue_one: 'In {{count}} server, the longest {{length}}' }) }
      // …and one newer than this app, by its key (0.9.20)
      default: return { ok: c.ok, text: String(newerThanThisApp(c.key)) }
    }
  })
}

/** Earned's conditions as one line (the audit log, the confirm): "account 60 days old, email confirmed…". */
export function conditionsInWords(c: EarnedConditions, emailEnabled = true) {
  const parts = [
    c.age.on && t('account {{count}} days old', { count: c.age.days }),
    c.email.on && emailEnabled && t('email confirmed'),
    c.twoStep.on && t('two-step sign-in on'),
    c.clean.on && t('no trouble in {{count}} days', { count: c.clean.days }),
    c.member.on && t('a member of a server for {{count}} days', { count: c.member.days }),
  ].filter(Boolean) as string[]
  // Each a phrase of its own, joined as the language lists them ("…, email confirmed and two-step sign-in on")
  return parts.length ? andList(parts) : t('nothing')
}

/** "by Eric’s invite", "by asking · Bram said yes", "earned", "by Bram", "at sign-up", "by an Admin". */
export function madeByWords(m: Pick<HostMadeView, 'how' | 'by'>) {
  const who = m.by?.name.trim().split(/\s+/)[0]
  switch (m.how as HostHow) {
    case 'invite': return who ? t('by {{name}}’s invite', { name: who }) : t('by a host invite')
    case 'request': return who ? t('by asking · {{name}} said yes', { name: who }) : t('by asking')
    case 'earned': return t('earned')
    case 'new-account': return t('at sign-up')
    default: return who ? t('by {{name}}', { name: who }) : t('by an Admin')
  }
}

/** How far the chain and a take reach (the server's CHAIN_DEPTH, 20 levels), in words. */
export const CHAIN_DEPTH_WORDS = tk('20 levels')

/**
 * "a User", "an Admin", "a Moderator": the article as it's said (a User, not an User). English's grammar: a sentence
 * that uses it becomes two whole messages when it moves ("you are a {{rank}}" and "you are an {{rank}}"), as Instance
 * admin's phone menu does, and this stays for English's choice between them.
 */
export const withArticle = (word: string) => `${/^(?:[aeio]|u(?!s))/i.test(word) ? 'an' : 'a'} ${word}`

/** The "made" count's words: "made 2". */
export const madeWords = (n: number) => t('made {{count}}', { count: n })
