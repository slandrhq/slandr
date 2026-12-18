import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import i18next, { type TOptions } from 'i18next'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { LANGUAGES, PSEUDO_LANGUAGE, SOURCE_LANGUAGE, inEnglish, intlLocale, isAccountLanguage, negotiate, type AccountLanguage } from '@slandr/shared'

/**
 * The server's words in people's languages (0.9.20): the same catalogs as the app (packages/shared/locales; the build
 * copies them to dist/locales), read once at start, with each phrase's English as its key.
 *
 * - `req.t('…')` in a route: the language of whoever asked. Their account's when they have chosen one, else the best of
 *   what their browser accepts (Accept-Language, which the app sends) among the languages the instance offers, else
 *   the instance's own.
 * - `const t = tFor(language)`, then `t('…')`, for words that go to someone else (an email, a push, a notice), in theirs.
 * - `const t = htmlFor(language)`, then `t('…')`, for words put into HTML (the public pages, emails): the values it
 *   fills in are escaped.
 * Always through a function named `t` (or `req.t`): the extraction (i18next.config.ts) finds `t('…')` and `x.t('…')`
 * only, so calling tFor's answer on the spot, or keeping it under another name (`const say = …`), would leave the
 * phrase out of the catalog (scripts/i18n/check.mjs refuses both).
 * A phrase with no translation is its English. Every /api answer says which language its words are in (Content-Language:
 * the request's when the server has its words in it, else English) and that they depend on Accept-Language (Vary).
 * A bot's requests are answered in English: its program reads the words, and its developer wrote it against them.
 */

type Translate = (key: string, options?: TOptions) => string

const here = path.dirname(fileURLToPath(import.meta.url))
// dist/app.js (built, the copy beside it), or src/lib/i18n.ts (development, the repository's)
const LOCALES = [path.resolve(here, 'locales'), path.resolve(here, '../locales'), path.resolve(here, '../../../../packages/shared/locales')].find((dir) => existsSync(dir))

const NAMESPACES = ['server', 'shared'] as const
const resources: Record<string, Record<string, Record<string, string>>> = {}
const translated = new Set<string>([SOURCE_LANGUAGE])
if (LOCALES) {
  for (const language of readdirSync(LOCALES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    for (const ns of NAMESPACES) {
      const file = path.join(LOCALES, language, `${ns}.json`)
      if (!existsSync(file)) continue
      const catalog = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
      ;(resources[language] ??= {})[ns] = language === SOURCE_LANGUAGE ? Object.fromEntries(Object.entries(catalog).filter(([k, v]) => k !== v)) : catalog
      if (language !== SOURCE_LANGUAGE && Object.keys(catalog).length) translated.add(language)
    }
  }
} else console.warn('No language catalogs found (packages/shared/locales): the server answers in English.')

const i18n = i18next.createInstance()
void i18n.init({
  resources,
  lng: SOURCE_LANGUAGE,
  fallbackLng: SOURCE_LANGUAGE,
  load: 'currentOnly',
  ns: [...NAMESPACES],
  defaultNS: 'server',
  fallbackNS: 'shared',
  keySeparator: false,
  nsSeparator: false,
  initAsync: false,
  returnNull: false,
  returnEmptyString: false,
  // JSON answers aren't HTML: htmlFor escapes what goes into a page or an email
  interpolation: { escapeValue: false },
})

const fixed = new Map<string, Translate>()
/** The server's words in a language (an unknown one is English) */
export function tFor(language: string | null | undefined): Translate {
  const lng = isAccountLanguage(language) ? language : SOURCE_LANGUAGE
  let t = fixed.get(lng)
  if (!t) { const made = i18n.getFixedT(lng); t = (key, options) => String(made(key, options as TOptions)); fixed.set(lng, t) }
  return t
}
/** The same, for HTML: the values filled in are escaped (the phrases themselves are the code's and the translators') */
export function htmlFor(language: string | null | undefined): Translate {
  const t = tFor(language)
  return (key, options) => t(key, { ...options, interpolation: { escapeValue: true } })
}
/** The language to write dates and numbers in for a language (the pseudo-language's is English's) */
export const localeFor = (language: string | null | undefined) => intlLocale(isAccountLanguage(language) ? language : SOURCE_LANGUAGE)
/** The locale an email's dates are written in: English as Slandr's emails always wrote them ("13 October 2026 at 19:52", en-GB), every other language its own */
export const emailDateLocale = (language: string | null | undefined) => (localeFor(language) === 'en' ? 'en-GB' : localeFor(language))
/** The language a page's or an email's words are in (its `lang`, 0.9.20): the language when the server has its words, else English */
export const wordsLanguage = (language: string | null | undefined) => (language && hasServerCatalog(language) ? language : SOURCE_LANGUAGE)
const englishList = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)
/** A list ("A, B and C") as a language writes it: English as Slandr's English always has (no comma before "and"), any other by Intl */
export const listFor = (language: string | null | undefined): ((items: string[]) => string) => {
  const locale = localeFor(language)
  return locale === 'en' ? englishList : (items) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(items)
}
/** Whether a language has the server's words translated (not counting English, which always has) */
export const hasServerCatalog = (language: string) => translated.has(language)

// What the instance offers (its settings): kept here as they're read, so a request's language costs no query
let offered: string[] = LANGUAGES.map((l) => l.code)
let instanceLanguage: string = SOURCE_LANGUAGE
/** The instance's languages, from its settings row (lib/instance.ts's getInstanceSettings, on every read) */
export function noteInstanceLanguages(row: { language?: string | null; languages?: string[] | null }) {
  if (row.language) instanceLanguage = row.language
  if (Array.isArray(row.languages)) offered = [SOURCE_LANGUAGE, ...row.languages.filter((l) => l !== SOURCE_LANGUAGE)]
}
export const instanceLanguageNow = () => instanceLanguage
export const offeredNow = () => offered

/** Whether a language can be chosen here: English and the pseudo-language always, the others while the instance offers them */
export function languageOffered(language: string, settings: { languages: string[] }) {
  return language === SOURCE_LANGUAGE || language === PSEUDO_LANGUAGE || (isAccountLanguage(language) && settings.languages.includes(language))
}

/**
 * The language of words written to someone other than the asker (an email, a push, a notice, S2): their account's while
 * the instance offers it, else the instance's. `row` is their user row (its `language`), or null for an address alone.
 */
export function languageOf(row: { language?: string | null } | null | undefined, fallback: AccountLanguage | null = null): AccountLanguage {
  const own = row?.language
  if (isAccountLanguage(own) && languageOffered(own, { languages: offered })) return own
  // (someone with no language of their own, writing to us now: what their browser asked for)
  if (fallback) return fallback
  return isAccountLanguage(instanceLanguage) ? instanceLanguage : SOURCE_LANGUAGE
}
/** The words for someone else, by their user row (languageOf) */
export const wordsFor = (row: { language?: string | null } | null | undefined): Translate => tFor(languageOf(row))

/** The language someone writing to the API gets: their account's (while it's offered), else what they accept among those offered, else the instance's */
export function requestLanguage(request: Pick<FastifyRequest, 'headers'> & { user?: object | null }): AccountLanguage {
  if ((request.user as { bot?: unknown } | null | undefined)?.bot === true) return SOURCE_LANGUAGE
  const own = (request.user as { language?: unknown } | null | undefined)?.language
  if (isAccountLanguage(own) && languageOffered(own, { languages: offered })) return own
  const header = request.headers['accept-language']
  const accepted = typeof header === 'string' ? header : undefined
  if (accepted?.split(',')[0].trim().toLowerCase() === PSEUDO_LANGUAGE.toLowerCase()) return PSEUDO_LANGUAGE
  const best = negotiate(accepted, offered)
  if (isAccountLanguage(best)) return best
  return isAccountLanguage(instanceLanguage) ? instanceLanguage : SOURCE_LANGUAGE
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The server's words in this request's language (lib/i18n.ts) */
    readonly t: Translate
    /** This request's language (lib/i18n.ts) */
    readonly language: AccountLanguage
  }
}

/**
 * An error a person reads, thrown where it happens and said where it's sent (S1): its phrase is a catalog key, marked with
 * tk() where it's thrown, and its values are filled in when it's said, in the language of whoever reads it. `message` is
 * its English, for logs, the problem report and code that reads it.
 */
export class Refusal extends Error {
  constructor(readonly phrase: string, readonly values: Record<string, unknown> = {}, options?: ErrorOptions) {
    super(inEnglish(phrase, values), options)
  }
}
/** What an error says to whoever asked: a Refusal in their language, anything else as it was written */
export const errorWords = (err: unknown, t: Translate): string =>
  err instanceof Refusal ? t(err.phrase, err.values) : err instanceof Error ? err.message : String(err)

// Whoever is asking, where the request isn't at hand (Better Auth's hooks run inside its handler): routes/auth sets it
const asking = new AsyncLocalStorage<AccountLanguage>()
/** Run `work` with the request's language as the asker's (routes/auth, around Better Auth's handler) */
export const withAsker = <T>(request: Pick<FastifyRequest, 'language'>, work: () => T): T => asking.run(request.language, work)
/** The asker's language, inside withAsker; null anywhere else */
export const askerLanguage = (): AccountLanguage | null => asking.getStore() ?? null
/** The asker's words, inside withAsker; the instance's language anywhere else */
export const askerT = (): Translate => tFor(askerLanguage() ?? instanceLanguage)

/**
 * A socket's words (S1): its account's language (kept on the socket at connect, and when it changes: socket/index.ts),
 * else what its browser accepted when it connected, else the instance's; English for a bot's.
 */
export function socketT(socket: { data: Record<string, unknown>; handshake: Pick<FastifyRequest, 'headers'> }): Translate {
  return tFor(requestLanguage({ headers: socket.handshake.headers, user: { language: socket.data.language ?? null, bot: socket.data.bot === true } }))
}

/** Adds a header's name to an answer's Vary, keeping what's there (CORS's Origin) */
export function vary(reply: FastifyReply, name: string) {
  const had = reply.getHeader('vary')
  const names = String(had ?? '').split(',').map((v) => v.trim()).filter(Boolean)
  if (names.includes('*') || names.some((v) => v.toLowerCase() === name.toLowerCase())) return
  reply.header('Vary', [...names, name].join(', '))
}

/** The language an answer's words are in: the request's when the server has its words in it, else English */
export const answeredIn = (request: FastifyRequest) => (hasServerCatalog(request.language) ? request.language : SOURCE_LANGUAGE)

/** `req.t` and `req.language` on every request, and each /api answer's Content-Language and Vary */
export function bindLanguages(fastify: FastifyInstance) {
  fastify.decorateRequest('language', { getter(this: FastifyRequest) { return requestLanguage(this) } })
  fastify.decorateRequest('t', { getter(this: FastifyRequest) { return tFor(requestLanguage(this)) } })
  fastify.addHook('onSend', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return
    vary(reply, 'Accept-Language')
    if (!reply.hasHeader('content-language')) reply.header('Content-Language', answeredIn(request))
  })
}
