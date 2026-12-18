import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { LANGUAGES, PSEUDO_LANGUAGE, SOURCE_LANGUAGE, intlLocale, isAccountLanguage, negotiate, type AccountLanguage } from '@slandr/shared'
import { formatNumber, setFormatLocale } from './clock'

/**
 * The app's language (0.9.20): i18next, with each phrase's English as its key (packages/shared/src/i18n).
 *
 * In a component: `const { t } = useTranslation()` and `t('Cancel')`; Instance admin's and Server settings' pages ask
 * for their own namespace, `useTranslation('admin')`, loaded with them (loadNamespace). Outside one: `i18n.t('…')`.
 *
 * The catalogs are packages/shared/locales/<language>/<namespace>.json (pnpm i18n writes English's from the code), one
 * chunk per language and namespace, loaded when that language is chosen. English's are in the app itself and carry
 * only what differs from their keys (a count's forms, a word with two senses: vite.config.ts's slimEnglish), since a
 * phrase with no entry is drawn as its key. The pseudo-language (en-XA) comes from them; the picker offers it only in a
 * development build.
 *
 * Which language: the account's (applied by the auth store once it's known), else a choice made signed out on this
 * browser, else the browser's own among those this instance offers, else the instance's, else English. The one last
 * drawn is kept on this device, so the next page's first paint (public/appearance.js sets <html lang>) and first words
 * are already in it.
 */

const LOCALES = '../../../../packages/shared/locales'
type Catalog = Record<string, string>
const english = import.meta.glob<Catalog>('../../../../packages/shared/locales/en/{app,admin,shared}.json', { import: 'default', query: '?slim', eager: true })
const others = import.meta.glob<Catalog>(['../../../../packages/shared/locales/*/{app,admin,shared}.json', '!../../../../packages/shared/locales/en/*.json'], { import: 'default' })

/** The namespaces the client draws from: its own, Instance admin's and Server settings' (loaded with them), the shared package's */
type ClientNamespace = 'app' | 'admin' | 'shared'
const START: ClientNamespace[] = ['app', 'shared']
const wanted = new Set<ClientNamespace>(START)

const fileOf = (language: string, ns: string) => `${LOCALES}/${language}/${ns}.json`
const englishOf = (ns: string) => english[fileOf(SOURCE_LANGUAGE, ns)] ?? {}

/** Whether a language has the app's words translated yet: until it does, it's listed but shows English (and isn't chosen by itself) */
export const hasCatalog = (code: string) => code === SOURCE_LANGUAGE || fileOf(code, 'app') in others

/** Kept on this device: the language last drawn (for the first paint) */
const SHOWN_KEY = 'slandr:lang'
/** Kept on this device: the language chosen signed out (the picker under sign-in), moved onto the account at sign-up */
export const SIGNED_OUT_KEY = 'slandr.language'
const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* private window, storage off */ } }

/** The languages this instance offers (the instance's settings; all of them until it says) */
let offered: string[] = LANGUAGES.map((l) => l.code)
/** The instance's own language: the fallback when nobody has chosen and the browser's isn't offered */
let instanceLanguage: string = SOURCE_LANGUAGE

/** What this browser asks for, most wanted first */
const browserLanguages = (): readonly string[] => (typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language])

/** The browser's own language among those offered and translated, or null */
export const browserLanguage = () => negotiate(browserLanguages(), offered.filter(hasCatalog))

/** "Same as this browser": the browser's own language among those offered and translated, else the instance's, else English */
export function browserDefault(): AccountLanguage {
  const browser = browserLanguage()
  if (browser && isAccountLanguage(browser)) return browser
  if (isAccountLanguage(instanceLanguage) && hasCatalog(instanceLanguage) && offered.includes(instanceLanguage)) return instanceLanguage
  return SOURCE_LANGUAGE
}

/** The language for someone signed out: a choice made here (the picker under sign-in), else the browser's (browserDefault) */
export function defaultLanguage(): AccountLanguage {
  const chosen = read(SIGNED_OUT_KEY)
  if (isAccountLanguage(chosen) && (chosen === PSEUDO_LANGUAGE || offered.includes(chosen))) return chosen
  return browserDefault()
}

/** The language dates and numbers are written in (Intl): the app's, with the browser's region where it speaks the same language */
export const appLocale = () => intlLocale(i18n.language || SOURCE_LANGUAGE, browserLanguages())
export const isPseudo = () => i18n.language === PSEUDO_LANGUAGE

async function load(language: string, namespaces: Iterable<ClientNamespace>) {
  if (language === SOURCE_LANGUAGE) return
  await Promise.all([...namespaces].map(async (ns) => {
    if (i18n.hasResourceBundle(language, ns)) return
    const loader = others[fileOf(language, ns)]
    if (!loader) return
    i18n.addResourceBundle(language, ns, await loader(), true, true)
  }))
}

function drawn(language: string) {
  setFormatLocale(appLocale(), language === PSEUDO_LANGUAGE)
  if (typeof document !== 'undefined') document.documentElement.lang = language
  write(SHOWN_KEY, language)
}

let started: Promise<void> | null = null
/** How long the first page waits for its language's words before drawing in English (ms) */
const FIRST_WORDS_WAIT = 4000
/** Before the app first draws: i18next with English's forms, and the language last drawn here (or the default) loaded. */
export function startLanguage(): Promise<void> {
  if (started) return started
  const last = read(SHOWN_KEY)
  const first = isAccountLanguage(last) && (last === PSEUDO_LANGUAGE || hasCatalog(last)) ? last : defaultLanguage()
  void i18n.use(initReactI18next).init({
    lng: SOURCE_LANGUAGE,
    fallbackLng: SOURCE_LANGUAGE,
    load: 'currentOnly',
    ns: START,
    defaultNS: 'app',
    // A key Instance admin's pages share with the rest of the app ("Cancel") is found in the app's namespace
    fallbackNS: ['app', 'shared'],
    // The English is the key: no nesting, no namespace prefix
    keySeparator: false,
    nsSeparator: false,
    resources: { [SOURCE_LANGUAGE]: { app: englishOf('app'), admin: englishOf('admin'), shared: englishOf('shared') } },
    partialBundledLanguages: true,
    initAsync: false,
    returnNull: false,
    // An empty translation is a missing one: the English shows
    returnEmptyString: false,
    // React escapes what it draws
    interpolation: { escapeValue: false },
    // (a namespace that arrives later, Instance admin's, redraws what reads from it: bindI18nStore)
    react: { useSuspense: false, bindI18n: 'languageChanged loaded', bindI18nStore: 'added', transKeepBasicHtmlNodesFor: ['br', 'strong', 'em', 'kbd', 'code'] },
  })
  // A count in a message ({{count, number}}) is lib/clock's formatNumber: the app's locale with the browser's region,
  // one formatter for the app, so "1,204 members" reads the same as every other number on the page
  i18n.services.formatter?.add('number', (value) => formatNumber(Number(value)))
  drawn(SOURCE_LANGUAGE)
  // The first page waits for its language's words, but not for long: a chunk that doesn't come (a flaky connection, a
  // server mid-update) leaves the page drawn in English, and the words arrive and redraw it if they still do
  started = first === SOURCE_LANGUAGE ? Promise.resolve() : Promise.race([changeLanguage(first), new Promise<void>((done) => setTimeout(done, FIRST_WORDS_WAIT))])
  return started
}

let changing = Promise.resolve()
/**
 * The app in another language, at once and without a reload: its catalogs loaded, every phrase drawn again
 * (react-i18next), dates and numbers built again (lib/clock), <html lang> and what's kept on this device changed. A
 * language with no catalog yet shows English words (with its own dates and numbers).
 */
export function changeLanguage(language: AccountLanguage | string): Promise<void> {
  const next = isAccountLanguage(language) ? language : SOURCE_LANGUAGE
  changing = changing.then(async () => {
    if (next === i18n.language) return drawn(next)
    await load(next, wanted)
    await i18n.changeLanguage(next)
    drawn(next)
  }).catch((err: unknown) => { console.error('Changing the language failed:', err) })
  return changing
}

/** A namespace a page draws from (Instance admin's and Server settings': 'admin'), loaded for the language now and any later one */
export async function loadNamespace(ns: ClientNamespace): Promise<void> {
  wanted.add(ns)
  await load(i18n.language, [ns])
}

/** What the instance offers (its settings, once known): the languages people can choose and its own */
export function setOffered(languages: readonly string[], language: string) {
  offered = [SOURCE_LANGUAGE, ...languages.filter((l) => l !== SOURCE_LANGUAGE)]
  instanceLanguage = language
}
export const offeredLanguages = () => offered

/**
 * Words the server writes in the instance's language, previewed here in it (0.9.20: a public page's made-up title and
 * description): the instance's language and a translate function for it, its catalog loaded first (English until then)
 */
export const instanceLanguageNow = () => instanceLanguage
export async function loadInstanceWords(ns: ClientNamespace): Promise<void> {
  await load(instanceLanguage, [ns])
}

export { i18n }
