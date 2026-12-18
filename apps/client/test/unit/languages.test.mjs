// Languages (0.9.20): which offered language someone gets, the pseudo-language keeping what a translation must keep,
// each language's plural forms, and the app's formatters following the app's language.
//   pnpm --filter @slandr/client test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accent, intlLocale, keptParts, negotiate, parseAcceptLanguage, pluralCategories, pseudo, LANGUAGES } from '../../../../packages/shared/src/i18n/index.ts'
import { setFormatLocale, shape, formatNumber } from '../../src/lib/clock.ts'
import { storageSize } from '../../src/lib/bytes.ts'
import { timeAgo } from '../../src/lib/time.ts'

const OFFERED = LANGUAGES.map((l) => l.code)

test('a browser’s language is matched by its tag, then by its language', () => {
  assert.equal(negotiate(['pt-BR'], OFFERED), 'pt-BR')
  assert.equal(negotiate(['es-MX', 'en'], OFFERED), 'es')
  assert.equal(negotiate(['fr-CA'], OFFERED), 'fr')
  assert.equal(negotiate(['pt-PT'], OFFERED), 'pt-BR')
  assert.equal(negotiate(['pt'], OFFERED), 'pt-BR')
  assert.equal(negotiate(['JA-jp'], OFFERED), 'ja')
  assert.equal(negotiate(['de', 'it'], OFFERED), null)
  assert.equal(negotiate(['de', 'fr'], OFFERED), 'fr')
})

test('a language the instance turned off isn’t matched', () => {
  assert.equal(negotiate(['es-MX', 'fr'], ['en', 'fr']), 'fr')
  assert.equal(negotiate(['es'], ['en']), null)
})

test('Accept-Language is read by its weights, q=0 left out', () => {
  assert.deepEqual(parseAcceptLanguage('en;q=0.5, es-MX, fr;q=0.8, ja;q=0'), ['es-MX', 'fr', 'en'])
  assert.equal(negotiate('de-DE,de;q=0.9,ja;q=0.8,en;q=0.7', OFFERED), 'ja')
  assert.equal(negotiate('', OFFERED), null)
  assert.equal(negotiate('*', OFFERED), null)
})

test('the pseudo-language is only its own exact tag', () => {
  assert.equal(negotiate(['en-XA'], [...OFFERED, 'en-XA']), 'en-XA')
  assert.equal(negotiate(['en-US'], [...OFFERED, 'en-XA']), 'en')
  assert.equal(negotiate(['en-US'], ['en-XA', 'en']), 'en')
})

test('the pseudo-language marks, accents and lengthens a phrase', () => {
  assert.equal(pseudo('Cancel'), '⟦Çåñçéļ······⟧')
  assert.match(pseudo('That didn’t work. Try again.'), /^⟦Ţĥåţ ðîðñ’ţ ŵöŕķ\. Ţŕý åĝåîñ\.·+⟧$/)
  assert.ok(pseudo('That didn’t work. Try again.').length > 'That didn’t work. Try again.'.length * 1.3)
  assert.doesNotMatch(pseudo('Moved Ada into General'), /[A-Za-z]/)
})

test('the pseudo-language keeps placeholders, tags, nesting and addresses exactly', () => {
  for (const phrase of [
    'Moved {{name}} into {{category}}.',
    '{{count, number}} people here',
    'Click <1>the logo</1> to go <strong>there</strong>.',
    'Line one<br/>line two',
    'See $t(Settings) for more',
    'Read https://docs.slandr.dev/admins/backups or write to help@example.com',
  ]) {
    const made = pseudo(phrase)
    assert.deepEqual(keptParts(made), keptParts(phrase), phrase)
    for (const part of keptParts(phrase)) assert.ok(made.includes(part), `${part} in ${made}`)
  }
  assert.ok(pseudo('Read https://docs.slandr.dev/x').includes('https://docs.slandr.dev/x'))
})

test('each language’s plural forms are CLDR’s', () => {
  assert.deepEqual(pluralCategories('en'), ['one', 'other'])
  assert.deepEqual(pluralCategories('en-XA'), ['one', 'other'])
  assert.deepEqual(pluralCategories('ja'), ['other'])
  for (const code of ['es', 'fr', 'pt-BR']) assert.deepEqual(pluralCategories(code), ['one', 'many', 'other'], code)
  // French and Brazilian Portuguese say 0 in the singular
  assert.equal(new Intl.PluralRules('fr').select(0), 'one')
  assert.equal(new Intl.PluralRules('pt-BR').select(0), 'one')
})

test('dates and numbers follow the app’s language, with the browser’s region where it speaks it', () => {
  assert.equal(intlLocale('en', ['en-GB', 'en']), 'en-GB')
  assert.equal(intlLocale('es', ['en-US']), 'es')
  assert.equal(intlLocale('es', ['en-US', 'es-MX']), 'es-MX')
  assert.equal(intlLocale('en-XA', ['en-US']), 'en-US')
  assert.equal(intlLocale('en-XA', ['fr']), 'en')
  assert.equal(intlLocale('pt-BR', []), 'pt-BR')
})

test('the formatters are built again in a new language, and accent their words in the pseudo-language', () => {
  const day = shape({ month: 'long', day: 'numeric', timeZone: 'UTC' })
  const when = '2026-10-14T12:00:00Z'
  setFormatLocale('en-US', false)
  assert.equal(day(when), 'October 14')
  assert.equal(formatNumber(12480), '12,480')
  assert.equal(storageSize(18.3 * 1024 ** 3), '18.3 GB')
  assert.equal(storageSize(340 * 1024), '340 KB')
  setFormatLocale('fr', false)
  assert.equal(day(when), '14 octobre')
  assert.equal(formatNumber(12480), '12 480')
  assert.match(storageSize(18.3 * 1024 ** 3), /^18,3\s?Go$/)
  assert.match(timeAgo(new Date(Date.now() - 3 * 3_600_000)), /^il y a 3 heures$/)
  setFormatLocale('en-US', true)
  assert.equal(day(when), `${accent('October')} 14`)
  assert.equal(storageSize(340 * 1024), '340 ĶƁ')
  assert.doesNotMatch(timeAgo(new Date(Date.now() - 3 * 3_600_000)), /[A-Za-z]/)
  setFormatLocale('en-US', false)
})
