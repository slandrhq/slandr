// The server's words in people's languages (0.9.20, S1/S2): which language a request is answered in, what an answer
// says it's in, and the words written for someone else. The catalogs are the repository's (only the pseudo-language,
// en-XA, has the server's words until the first translation lands), so a language without them answers in English.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Refusal, answeredIn, errorWords, languageOf, requestLanguage, socketT, tFor, htmlFor, emailDateLocale } from '../../src/lib/i18n.ts'

const asking = (header, user = null) => ({ headers: header === null ? {} : { 'accept-language': header }, user })
const pseudo = (s) => /^⟦[\s\S]*⟧$/.test(s)

test('a request is answered in the best of what its browser accepts among the languages offered', () => {
  assert.equal(requestLanguage(asking('es-MX,es;q=0.9,en;q=0.8')), 'es')
  assert.equal(requestLanguage(asking('fr-CA')), 'fr')
  assert.equal(requestLanguage(asking('de-DE,de;q=0.9,ja;q=0.8,en;q=0.7')), 'ja')
  assert.equal(requestLanguage(asking('en-XA')), 'en-XA')
})

test('Portugal’s Portuguese is answered in the Brazilian there is', () => {
  assert.equal(requestLanguage(asking('pt-PT,pt;q=0.9')), 'pt-BR')
})

test('an account’s language beats what the browser accepts, and a bot is answered in English', () => {
  assert.equal(requestLanguage(asking('en', { language: 'en-XA' })), 'en-XA')
  assert.equal(requestLanguage(asking('es', { language: 'fr' })), 'fr')
  assert.equal(requestLanguage(asking('es', { language: 'fr', bot: true })), 'en')
  assert.equal(requestLanguage(asking(null, { bot: true })), 'en')
})

test('an answer says the language its words are in: the request’s when the server has its words in it, else English', () => {
  assert.equal(answeredIn({ language: 'en-XA' }), 'en-XA')
  assert.equal(answeredIn({ language: 'es' }), 'en')
  assert.equal(answeredIn({ language: 'en' }), 'en')
})

test('a phrase in the pseudo-language keeps its values, and a count takes its singular in English', () => {
  const said = tFor('en-XA')('An instance keeps {{max}} filters at most. {{count}} were imported before the limit.', { max: 200, count: 24 })
  assert.ok(pseudo(said), said)
  assert.match(said, /200/)
  assert.match(said, /24/)
  const en = tFor('en')
  assert.equal(en('{{count}} hours', { count: 1, defaultValue_one: '{{count}} hour' }), '1 hour')
  assert.equal(en('{{count}} hours', { count: 3, defaultValue_one: '{{count}} hour' }), '3 hours')
})

test('words for HTML escape the values filled in, never the phrase', () => {
  assert.equal(htmlFor('en')('Join {{server}}', { server: '<b>&' }), 'Join &lt;b&gt;&amp;')
  assert.equal(htmlFor('en')('Runs on {{- slandr}}, free software', { slandr: '<a href="https://slandr.dev">Slandr</a>' }), 'Runs on <a href="https://slandr.dev">Slandr</a>, free software')
})

test('a Refusal is English in its message and in the reader’s words where it’s said', () => {
  const r = new Refusal('The list’s site answered {{status}}.', { status: 503 })
  assert.equal(r.message, 'The list’s site answered 503.')
  assert.ok(pseudo(errorWords(r, tFor('en-XA'))))
  assert.equal(errorWords(new Error('as written'), tFor('en-XA')), 'as written')
})

test('someone else’s words: their own language, else the instance’s', () => {
  assert.equal(languageOf({ language: 'en-XA' }), 'en-XA')
  assert.equal(languageOf({ language: null }), 'en')
  assert.equal(languageOf(null, 'es'), 'es')
  assert.equal(languageOf({ language: 'klingon' }), 'en')
})

test('a socket answers in its account’s language, kept on it', () => {
  const socket = { data: { language: 'en-XA', bot: false }, handshake: { headers: { 'accept-language': 'en' } } }
  assert.ok(pseudo(socketT(socket)('You must be logged in.')))
  socket.data.language = null
  assert.equal(socketT(socket)('You must be logged in.'), 'You must be logged in.')
})

test('English email dates are written as they always were', () => {
  assert.equal(emailDateLocale('en'), 'en-GB')
  assert.equal(emailDateLocale('en-XA'), 'en-GB')
  assert.equal(emailDateLocale('fr'), 'fr')
})
