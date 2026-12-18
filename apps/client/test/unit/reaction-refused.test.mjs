// A refused reaction says why (0.10.0 react-toast): lib/reactionRefused's reactionRefusal maps what refused it to one of
// the five sentences approved on 2026-11-20, as the app draws them in English, or to nothing where the words are
// already on screen (the send gate's hold). Two refusals say the instance's own words instead (decided 2026-11-20): the
// day's sealed limit (429 SEALED_LIMIT) and a message's most different reactions (409 TOO_MANY_KINDS, and the sealed
// path's own count). stores/messageStore's react shows it as a toast, once per refusal.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { reactionRefusal, SAID, NOT_READY, OWN_WORDS } = await import('../../src/lib/reactionRefused.ts')

// An ApiError's shape (lib/api.ts): its status, and the whole body the instance sent
const refused = (status, code, message = 'words') => Object.assign(new Error(message), { name: 'ApiError', status, body: code ? { error: 'x', code, message } : { error: 'x', message } })

const NOT_ALLOWED = 'You can’t react here.'
const TOO_MANY = 'Too many reactions at once. Try again in a moment.'
const NOT_READY_WORDS = 'Couldn’t add your reaction: encryption isn’t ready on this device yet.'
const ADD = 'Couldn’t add your reaction. Try again.'
const REMOVE = 'Couldn’t remove your reaction. Try again.'
// The instance's own words for these two, as its routes send them (routes/e2ee, routes/reactions)
const DAY = 'That’s a lot of reactions and votes for one day here. Try again tomorrow.'
const KINDS = 'A message can have 20 different reactions at most.'
const REACT_HERE = 'This conversation is encrypted, and this version of Slandr can’t react in it. To react here, continue without encryption.'

const cases = [
  ['403, no code (read-only, Add reactions taken away)', refused(403), true, NOT_ALLOWED],
  ['403 NO_ADD_REACTIONS', refused(403, 'NO_ADD_REACTIONS'), true, NOT_ALLOWED],
  ['403 ABOUT_NOT_ACCEPTED', refused(403, 'ABOUT_NOT_ACCEPTED'), true, NOT_ALLOWED],
  ['403 a timeout (a limit\'s code)', refused(403, 'TIMED_OUT'), true, NOT_ALLOWED],
  ['403 taking one off', refused(403, 'NO_ADD_REACTIONS'), false, NOT_ALLOWED],
  ['429 adding', refused(429), true, TOO_MANY],
  ['429 taking off', refused(429), false, TOO_MANY],
  // (1.0.0: the instance's own words, which say to continue without encryption; its sentence when it gave none)
  ['409 ENCRYPTED_ONLY, in the instance\'s words', refused(409, 'ENCRYPTED_ONLY', REACT_HERE), true, REACT_HERE],
  ['409 ENCRYPTED_ONLY with no words', refused(409, 'ENCRYPTED_ONLY', ''), true, NOT_READY_WORDS],
  ['no keys in this browser (sendEvent, no engine)', Object.assign(new Error('x'), { [NOT_READY]: true }), true, NOT_READY_WORDS],
  ['409 another code (the most reactions a message takes)', refused(409), true, ADD],
  ['409 STALE_EPOCH again after its own retry', refused(409, 'STALE_EPOCH'), true, ADD],
  ['400 not one emoji', refused(400), true, ADD],
  ['404 the message gone', refused(404), true, ADD],
  ['500', refused(500), true, ADD],
  ['500 taking off', refused(500), false, REMOVE],
  ['offline: fetch\'s TypeError, adding', new TypeError('Failed to fetch'), true, ADD],
  ['offline: fetch\'s TypeError, taking off', new TypeError('Failed to fetch'), false, REMOVE],
  ['status 0 (no answer)', refused(0), false, REMOVE],
  ['a thrown string', 'nope', true, ADD],
  ['nothing at all', undefined, false, REMOVE],
  ['the send gate\'s hold: its words are on screen already', Object.assign(new Error('Checking…'), { [SAID]: true }), true, null],
  ['429 SEALED_LIMIT: the instance\'s own words', refused(429, 'SEALED_LIMIT', DAY), true, DAY],
  ['429 SEALED_LIMIT taking one off: the same words', refused(429, 'SEALED_LIMIT', DAY), false, DAY],
  ['429 SEALED_LIMIT with no words: the table\'s', refused(429, 'SEALED_LIMIT', ''), true, TOO_MANY],
  ['409 TOO_MANY_KINDS: the instance\'s own words', refused(409, 'TOO_MANY_KINDS', KINDS), true, KINDS],
  ['the sealed path\'s own count of different reactions', Object.assign(new Error(KINDS), { [OWN_WORDS]: true }), true, KINDS],
  ['a code with another status isn\'t taken for it (409 SEALED_LIMIT)', refused(409, 'SEALED_LIMIT', DAY), true, ADD],
  ['…nor 429 TOO_MANY_KINDS', refused(429, 'TOO_MANY_KINDS', KINDS), true, TOO_MANY],
  ['429 SEALED_LIMIT, words of 160 characters: shown', refused(429, 'SEALED_LIMIT', 'x'.repeat(160)), true, 'x'.repeat(160)],
  ['429 SEALED_LIMIT, words of 161 characters: the table\'s', refused(429, 'SEALED_LIMIT', 'x'.repeat(161)), true, TOO_MANY],
  ['409 TOO_MANY_KINDS, 2,340 characters: the table\'s', refused(409, 'TOO_MANY_KINDS', 'Lie. '.repeat(468)), true, ADD],
  ['the sealed path\'s own cap, too long: the table\'s', Object.assign(new Error('y'.repeat(161)), { [OWN_WORDS]: true }), true, ADD],
]

for (const [name, err, add, want] of cases) {
  test(`a refused reaction: ${name} → ${want === null ? 'no toast' : `“${want}”`}`, () => {
    assert.equal(reactionRefusal(err, add), want)
  })
}

test('each of the five sentences is in the English catalog as itself', async () => {
  const { readFileSync } = await import('node:fs')
  const app = JSON.parse(readFileSync(new URL('../../../../packages/shared/locales/en/app.json', import.meta.url), 'utf8'))
  for (const s of [NOT_ALLOWED, TOO_MANY, NOT_READY_WORDS, ADD, REMOVE]) assert.equal(app[s], s, s)
})
