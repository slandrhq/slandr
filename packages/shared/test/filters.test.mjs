// The dressed-up matching (0.10.0, S9): its cost is the message's length × the filter's size, whatever either says; it
// reads what the regular expression it replaced read, and it sees the word boundaries the text has and no others.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FILTER_ALLOWED_MAX, FILTER_READS_MAX, FILTER_STEPS_MAX, FILTER_WORDS_MAX, FilterSchema, FilterWordSchema, compileFilter, filterHit, filterSteps, filterTextLength, looseText, readFilter } from '../dist/index.js'

const hit = (words, text) => filterHit(compileFilter({ words, loose: true }), text)
/** A reading to its end, without stopping. */
const drain = (reading) => { let step = reading.next(); while (!step.done) step = reading.next(); return step.value }
/** One message against a compiled filter, in ms. */
const took = (c, text) => { const t0 = performance.now(); filterHit(c, text); return performance.now() - t0 }
const fill = (unit) => unit.repeat(Math.ceil(4000 / unit.length)).slice(0, 4000)

// ------------------------------------------------------------ the regular expression it replaced, kept to compare with
const L = '\\p{L}\\p{N}'
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const STAND_INS = { a: 'a4@', b: 'b8', e: 'e3', g: 'g9', i: 'i1!|', l: 'l1|', o: 'o0', s: 's5$', t: 't7+', z: 'z2' }
function oldSource(pattern) {
  return looseText(pattern).trim().split(/\s+/).map((w) => {
    const star = w.endsWith('*')
    const chars = [...(star ? w.slice(0, -1) : w)]
    let out = ''
    for (let i = 0; i < chars.length;) {
      let n = 1
      while (chars[i + n] === chars[i]) n++
      const c = chars[i]
      const set = STAND_INS[c]
      const one = set ? `[${[...set].map(esc).join('')}]` : esc(c)
      out += /\p{L}/u.test(c) ? `${one}${n === 1 ? '+' : `{${n},}`}` : one.repeat(n)
      i += n
    }
    return out + (star ? `[${L}]*` : '')
  }).join('\\s*')
}
const oldDressed = (words, text) => new RegExp(`(?<![${L}])(?:${words.map(oldSource).join('|')})(?![${L}])`, 'iu').test(looseText(text))
const oldPlainSource = (pattern) => pattern.normalize('NFKC').toLowerCase().trim().split(/\s+/).map((w) => {
  const star = w.endsWith('*')
  return esc(star ? w.slice(0, -1) : w) + (star ? `[${L}]*` : '')
}).join('\\s+')
const oldPlain = (words, text) => new RegExp(`(?<![${L}])(?:${words.map(oldPlainSource).join('|')})(?![${L}])`, 'iu').test(text.normalize('NFKC').toLowerCase())

// A small random generator, seeded, so a failure comes back the same
let seed = 20261101
const rnd = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n }
const pick = (s) => { const a = [...s]; return a[rnd(a.length)] }

// FILTER_RUNS=40000 for a longer look; the seed is the same each time, FILTER_SEED for another
const RUNS = Number(process.env.FILTER_RUNS ?? 6000)
seed = Number(process.env.FILTER_SEED ?? seed)

test('it reads what the old regular expression read: thousands of random words and messages, one answer each', () => {
  const wordChars = 'ilaeostgzbxy14305$!|@+-.'
  const textChars = 'ilaeostgzbxyILAE140358$!|@+-._ *  \n·é'
  let hits = 0
  let plainHits = 0
  for (let run = 0; run < RUNS; run++) {
    const words = Array.from({ length: 1 + rnd(3) }, () => {
      const parts = Array.from({ length: 1 + rnd(3) }, () => Array.from({ length: 1 + rnd(5) }, () => pick(wordChars)).join('') + (rnd(4) === 0 ? '*' : ''))
      return parts.join(' ')
    }).filter((w) => looseText(w).trim())
    if (!words.length) continue
    // Half the time the message is built from a word, dressed, so that matches happen
    let text = Array.from({ length: rnd(14) }, () => pick(textChars)).join('')
    if (rnd(2)) {
      const w = words[rnd(words.length)].replace(/\*/g, () => (rnd(2) ? 'xy' : ''))
      const dressed = [...w].map((c) => (STAND_INS[c] && rnd(2) ? pick(STAND_INS[c]) : c) + (rnd(5) === 0 ? c : '')).join('')
      text = `${rnd(2) ? pick(textChars) : ''}${dressed}${rnd(2) ? pick(textChars) : ''}`
    }
    const want = oldDressed(words, text)
    const compiled = compileFilter({ words, loose: true })
    const got = compiled.dressed ? drain(compiled.dressed.first(looseText(text))) : null
    assert.equal(got !== null, want, JSON.stringify({ words, text }))
    if (want) hits++
    // …and the strict reading, on what's written plainly
    const plainText = rnd(2) ? text : `${pick(textChars)}${words[0].replace(/\*/g, 'xy')}${pick(textChars)}`
    const wantPlain = oldPlain(words, plainText)
    assert.equal(drain(compiled.strict.first(plainText.normalize('NFKC').toLowerCase())) !== null, wantPlain, JSON.stringify({ strict: words, plainText }))
    if (wantPlain) plainHits++
  }
  assert.ok(hits > RUNS / 8 && plainHits > RUNS / 8, `only ${hits} and ${plainHits} matches: this tested too little`)
})

test('the reader\'s chain: split up by other letters, spaces or none, a word that saves takes no time', () => {
  const word = [...Array(19).fill('ilia'), 'x'].join(' ')
  assert.equal(FilterSchema.safeParse({ name: 'x', words: [word] }).success, true)
  const text = Array(19).fill('11111a').join(' ')
  assert.ok(took(compileFilter({ words: [word], loose: true }), text) < 5)
  const glued = `${'ilia'.repeat(9)}x`
  assert.ok(took(compileFilter({ words: [glued], loose: true }), '11111a'.repeat(10)) < 5)
})

test('the reader\'s bulk filter: 1000 words starting ili, on a full message of stand-ins', () => {
  const letters = 'abcdefghjkmnopqrstuvwxyz'
  const words = []
  for (const a of letters) for (const b of letters) for (const c of letters) if (words.length < 1000) words.push(`ili${a}${b}${c}`)
  const c = compileFilter({ words, loose: true })
  for (const unit of [`${'1|'.repeat(8)} `, '1|1|1|1| ', '1|', '1']) assert.ok(took(c, fill(unit)) < 50, unit)
})

// As many words as a filter can hold that keep the strict and the dressed readings going at once, on every character
const fullWords = () => {
  const words = []
  let total = 0
  for (let i = 0; i < FILTER_WORDS_MAX; i++) {
    const word = `${'a* '.repeat(32).slice(0, 96).trim()} q${i.toString(36)}`
    if (total + word.length > FILTER_STEPS_MAX) break
    total += word.length
    words.push(word)
  }
  return words
}
const best = (c, t) => Math.min(took(c, t), took(c, t), took(c, t))

test('the worst filter there can be: time grows with the message and the filter, no faster', () => {
  const words = fullWords()
  assert.equal(FilterSchema.safeParse({ name: 'x', words }).success, true)
  const full = compileFilter({ words, loose: true }), quarter = compileFilter({ words: words.slice(0, words.length >> 2), loose: true })
  const text = fill('a ')
  assert.ok(best(full, text) < 12 * Math.max(best(quarter, text), 1), 'four times the filter is about four times the work')
  assert.ok(best(full, text) < 2.5 * Math.max(best(full, text.slice(0, 2000)), 1) + 5, 'twice the message is about twice the work')
  // The ceiling this release reports, with a margin for a slow machine: see notes
  assert.ok(best(full, text) < 200)
})

test('normalized, not as typed: a word or a phrase that grows past the limit is refused', () => {
  const E = '\uFDFA'
  assert.equal(FilterWordSchema.safeParse(E.repeat(99)).success, false)
  assert.equal(FilterSchema.safeParse({ name: 'x', words: ['fine'], allowed: [E.repeat(99)] }).success, false)
  assert.equal(FilterWordSchema.safeParse('a'.repeat(100)).success, true)
  assert.equal(FilterWordSchema.safeParse('\uD55C'.repeat(100)).success, true, 'Hangul reads as it is')
  assert.equal(FilterSchema.safeParse({ name: 'x', words: Array.from({ length: 500 }, (_, i) => `${'a'.repeat(99)}${i % 10}`) }).success, false, 'too much together')
})

test('a word saved before the limit: still caught as written, by how it starts; not read for dressed-up spellings', () => {
  const E = '\uFDFA'
  const word = `${E.repeat(99)}x`
  const c = compileFilter({ words: [word, 'scam'], loose: true })
  assert.equal(filterHit(c, E.repeat(99))?.word, word)
  assert.equal(filterHit(c, 'nothing here'), null)
  assert.equal(filterHit(c, 'sc4m')?.word, 'scam', 'its neighbours keep their dressed reading')
  assert.ok(best(c, E.repeat(4000)) < 100)
})

test('an allowed phrase over the limit isn\'t read: what it would have let through is caught', () => {
  const phrase = `${'\uFDFA'.repeat(99)} scam`
  assert.equal(filterHit(compileFilter({ words: ['scam'], allowed: [phrase], loose: false }), phrase)?.word, 'scam')
})

test('a text that grows reads at most twice its length, and padding hides nothing written after it', () => {
  const E = '\uFDFA'
  assert.equal(hit(['scam'], `${E.repeat(3000)} scam`)?.word, 'scam')
  assert.equal(hit(['scam'], `${E.repeat(3000)} sc4m`)?.word, 'scam')
  assert.equal(hit(['\u0639\u0644\u064A\u0647'], E)?.dressed, false, 'and a few are still written out')
  assert.ok(best(compileFilter({ words: fullWords(), loose: true }), E.repeat(4000)) < 200)
  assert.equal([...looseText('\uD55C\uAE00')].length, 2, 'Hangul read whole in the loose pass')
  assert.equal(hit(['\uD55C\uAE00'], '\uD55C\uAE00 here')?.word, '\uD55C\uAE00')
})

test('the reader\'s allowed phrases, at each scale: no phrase re-reads the text past a budget', () => {
  const E = '\uFDFA', A = E.normalize('NFKC')
  const heads = ['\u0627\u0644\u0644\u0647 \u0639\u0644\u064A\u0647 \u0648\u0633\u0644\u0645', '\u0639\u0644\u064A\u0647 \u0648\u0633\u0644\u0645', '\u0648\u0633\u0644\u0645']
  const long = Array.from({ length: FILTER_ALLOWED_MAX - 3 }, (_, i) => `${`${heads[i % 3]} ${A} `.repeat(3).slice(0, 110)}${String.fromCharCode(0x4e00 + i)}`)
  const c = compileFilter({ words: ['zz'], allowed: ['\u0627\u0644\u0644\u0647', '\u0639\u0644\u064A\u0647', '\u0648\u0633\u0644\u0645\u0635\u0644\u0649', ...long], loose: true })
  assert.ok(best(c, E.repeat(4000)) < 200)
  const ascii = compileFilter({ words: ['zz'], allowed: ['a', ...Array.from({ length: 199 }, (_, i) => `${'a '.repeat(48).trim()} ${String.fromCharCode(0x4e00 + i)}`)], loose: true })
  assert.ok(best(ascii, fill('a ')) < 200)
})

test('when the budget runs out, what\'s left is caught, not forgiven', () => {
  const near = Array.from({ length: 50 }, (_, i) => `${'a '.repeat(48).trim()} ${String.fromCharCode(0x4e00 + i)}`)
  assert.equal(filterHit(compileFilter({ words: ['a'], allowed: ['a'], loose: false }), fill('a ')), null, 'with nothing nearly matching, all of it goes')
  assert.equal(filterHit(compileFilter({ words: ['a'], allowed: ['a', ...near], loose: false }), fill('a '))?.word, 'a')
})

test('two readings of one filter at once, each pausing, don\'t mix', () => {
  const c = compileFilter({ words: ['scam', 'nitro'], allowed: ['not a scam'], loose: true })
  const one = readFilter(c, `${fill('x ').slice(0, 3000)}sc4m`), two = readFilter(c, `${fill('y ').slice(0, 3000)} clean`), three = readFilter(c, `${fill('z ').slice(0, 3000)} n1tr0`)
  const done = new Map()
  while (done.size < 3) for (const [name, r] of [['one', one], ['two', two], ['three', three]]) { if (done.has(name)) continue; const step = r.next(); if (step.done) done.set(name, step.value) }
  assert.deepEqual([done.get('one')?.word, done.get('two'), done.get('three')?.word], ['scam', null, 'nitro'])
})

test('a filter at its limits keeps what it says it keeps, a few MB at most', () => {
  const c = compileFilter({ words: fullWords(), allowed: Array.from({ length: FILTER_ALLOWED_MAX }, (_, i) => `${'a '.repeat(48).trim()} ${i}`), loose: true })
  assert.ok(c.bytes < 3_000_000, String(c.bytes))
})

test('a dotless ı is a letter of its own', () => {
  assert.equal(filterHit(compileFilter({ words: ['sik'], loose: false }), 's\u0131k'), null)
  assert.equal(filterHit(compileFilter({ words: ['s\u0131k'], loose: false }), 'sik'), null)
  assert.equal(filterHit(compileFilter({ words: ['s\u0131k'], loose: false }), 's\u0131k')?.word, 's\u0131k')
  assert.equal(hit(['sik'], 's\u0131k')?.dressed, true, 'as a look-alike, read loosely, as it always was')
})

test('it makes no word boundary the text doesn\'t have', () => {
  const url = 'https://university.example.edu/courses/2026/spring/modules/w4/class-notes/index.html?term=spring'
  assert.equal(hit(['ass'], url), null)
  for (const pad of ['x'.repeat(64), 'x'.repeat(63), 'x'.repeat(128)]) assert.equal(hit(['scam'], `${pad}scam`), null)
  assert.equal(hit(['scam'], `${'x'.repeat(200)} scam`)?.word, 'scam')
})

test('every word the first version of this fix refused works, stored or new, plain and dressed', () => {
  for (const [word, text] of [['milli*', 'm1ll1ons'], ['billi*', 'b1ll10ns'], ['willi*', 'w1ll1am'], ['chilli*', 'ch1ll1es'], ['civili*', 'c1v1l1an'], ['phili*', 'ph1l1p'],
    ['lillian', '|1ll1an'], ['liliana', 'l1l1ana'], ['lilith', 'l1l1th'], ['free* nitro* gift* card', 'fr33dom n1tr0s g1fty card'], ['ilililil', '1l1l1l1l']]) {
    assert.equal(FilterSchema.safeParse({ name: 'x', words: [word] }).success, true, word)
    assert.equal(hit([word], text)?.word, word, text)
    assert.equal(hit([word], text)?.dressed, true, text)
  }
})

test('dressed-up spellings still work, however long the message', () => {
  for (const [word, text] of [['free nitro', 'fr33 n1tr0'], ['scam*', '$c4mmers here'], ['nitro', 'n i t r o'], ['million', 'm1||10n'], ['nitro', 'nіtro'], ['steam gift*', 'st3am g1fts']]) {
    assert.equal(hit([word], text)?.word, word, text)
  }
  assert.equal(hit(['fuck'], `f${'u'.repeat(3000)}ck`)?.word, 'fuck')
  assert.equal(hit(['scam'], `${'!'.repeat(3000)}sc4m`)?.word, 'scam')
  assert.equal(hit(['scam'], `${'word '.repeat(790)}sc4m`)?.word, 'scam')
  assert.equal(hit(['scam'], `${'x'.repeat(3000)} sc4m`)?.word, 'scam')
})

test('allowed phrases: taken out as the old expression took them out, for one phrase of any shape', () => {
  const chars = 'abc1 *  x.'
  const replaced = (phrase, text) => text.normalize('NFKC').toLowerCase().replace(new RegExp(`(?<![${L}])(?:${oldPlainSource(phrase)})(?![${L}])`, 'giu'), ' ')
  let differed = 0
  for (let run = 0; run < RUNS; run++) {
    const phrase = Array.from({ length: 1 + rnd(3) }, () => Array.from({ length: 1 + rnd(3) }, () => pick('abc1x')).join('') + (rnd(3) === 0 ? '*' : '')).join(' ')
    const plain = phrase.replace(/\*/g, () => (rnd(2) ? 'bc' : ''))
    const text = rnd(3) ? `${pick(chars)}${plain}${pick(chars)}${plain}${pick(chars)}` : Array.from({ length: rnd(16) }, () => pick(chars)).join('')
    const word = 'zq'
    // A filter word put where the phrase was shows what's left: found in the text only if it's outside what's taken out
    const both = compileFilter({ words: [word], allowed: [phrase], loose: false })
    const probe = `${text} zq`
    const want = filterHit(compileFilter({ words: [word], loose: false }), replaced(phrase, probe))?.word
    assert.equal(filterHit(both, probe)?.word, want, JSON.stringify({ phrase, text }))
    // …and a word inside the phrase is forgiven, or not, the same
    const inside = plain.split(/\s+/)[0]
    if (!inside) continue
    const asked = compileFilter({ words: [inside], allowed: [phrase], loose: false })
    const old = filterHit(compileFilter({ words: [inside], loose: false }), replaced(phrase, text))?.word ?? null
    const now = filterHit(asked, text)?.word ?? null
    assert.equal(now, old, JSON.stringify({ phrase, text, inside }))
    if (filterHit(compileFilter({ words: [inside], loose: false }), text) && !old) differed++
  }
  assert.ok(differed > RUNS / 50, `only ${differed} forgiven: this tested too little`)
})

test('allowed phrases at their limits take no time, whatever they say', () => {
  const stars = Array.from({ length: FILTER_ALLOWED_MAX }, (_, i) => `${'a* '.repeat(33).trim()}${i}`)
  const chain = Array.from({ length: FILTER_ALLOWED_MAX }, (_, i) => `${'ab* '.repeat(25).trim()} q${i}`)
  for (const allowed of [stars, chain]) {
    const t0 = performance.now()
    const c = compileFilter({ words: ['scam'], allowed, loose: true })
    assert.ok(performance.now() - t0 < 100, 'building')
    for (const unit of ['ab ', 'ab', 'a          ', 'a a a a ']) assert.ok(took(c, fill(unit)) < 60, unit)
  }
})

test('thousands of short allowed phrases give way as they go', () => {
  // Each reading is too short to pause by itself: without counting across them, a page stopped the server for 800 ms
  const text = 'ab '.repeat(33000)
  const pauses = (allowed) => { const reading = readFilter(compileFilter({ words: ['zz'], allowed, loose: true }), text); let n = 0; while (!reading.next().done) n++; return n }
  const plain = pauses([])
  const forgiven = pauses(['ab'])
  assert.ok(forgiven > plain + 150, `${forgiven} pauses forgiving, ${plain} without`)
})

test('padding hides no word: what stands for an unread character is no letter, so the words beside it stay whole', () => {
  const pad = 'ﷺ'.repeat(14) + ' '
  const hit = (word, text) => !!filterHit(compileFilter({ words: [word], loose: true }), text)
  for (const [word, text] of [['kill', '…kill…'], ['free nitro', '…free nitro…'], ['kill', '……kill'], ['kill', '… kill…'], ['kill', '…k1ll…']]) {
    assert.ok(hit(word, text), `${text} alone`)
    assert.ok(hit(word, pad + text), `${text} after padding`)
  }
  for (const [padding, times] of [['…', 130], ['㌀', 80], ['㌖', 50], ['㎯', 80], ['ﬃ', 130], ['⑽', 90], ['ﷻ', 50], ['ﷺ', 200]]) {
    assert.ok(hit('kill', `${padding.repeat(times)} kill…`), `${padding} × ${times}`)
    assert.ok(hit('kill', `kill… ${padding.repeat(times)}`), `after it, ${padding} × ${times}`)
  }
})

test('a character that writes out to three or fewer is always written out, whatever padding came first', () => {
  const pad = 'ﷺ'.repeat(14) + ' '
  const hit = (word, text) => !!filterHit(compileFilter({ words: [word], loose: true }), text)
  for (const [word, text] of [['stupid', 'ﬆupid'], ['bastard', 'baﬆard'], ['fire', 'ﬁre'], ['hate', '㏊te']]) {
    assert.ok(hit(word, pad + '…' + text), text)
    assert.ok(hit(word, 'ﷺ'.repeat(400) + ' ' + text), `${text} after a long run`)
  }
})

test('a text is read as about three times its length at most, and the largest characters take what\'s left', () => {
  const room = FILTER_READS_MAX * 2
  assert.equal(filterTextLength('ﷺ'), 18)
  assert.equal(filterTextLength('ﬃ'.repeat(4000)), 12000)
  for (const text of ['ﷺ'.repeat(4000), 'ﬃ'.repeat(2000) + 'ﷺ'.repeat(2000), 'ﷺ'.repeat(2000) + 'ﬃ'.repeat(2000), '㌖'.repeat(4000), 'ﷺ'.repeat(5)]) {
    assert.ok(filterTextLength(text) <= [...text].length * 3 + room, `${text.slice(0, 2)}: ${filterTextLength(text)}`)
  }
  // Written out while there's room, and the ones past it left unread, as no letter
  const hit = (word, text) => !!filterHit(compileFilter({ words: [word], loose: false }), text)
  assert.ok(hit('kill', 'ﷺ'.repeat(4000) + ' kill'))
})

test('a filter\'s steps are known before it\'s compiled, and count what reading it costs', () => {
  assert.equal(filterSteps({ words: ['abc'], loose: false }), 3)
  assert.equal(filterSteps({ words: ['abc'], loose: true }), 6)
  assert.equal(filterSteps({ words: ['abc'], allowed: ['ab'], loose: true }), 10)
  // What a character writes out to counts, so ﷺ can't make a large filter look small
  assert.equal(filterSteps({ words: ['ﷺ'], loose: false }), 18)
  // Stored over the limits, as compileFilter keeps it: the first 120 steps plain, nothing dressed
  assert.equal(filterSteps({ words: ['x'.repeat(200)], allowed: ['y'.repeat(200)], loose: true }), FILTER_READS_MAX)
  assert.equal(filterSteps({ words: Array.from({ length: 1000 }, () => 'x'.repeat(118)), loose: true }), 118000 + FILTER_STEPS_MAX)
})

test('of allowed phrases from one start the longest goes, whichever is listed first', () => {
  for (const allowed of [['free', 'free nitro'], ['free nitro', 'free']]) assert.equal(filterHit(compileFilter({ words: ['nitro'], allowed, loose: false }), 'a free nitro here'), null)
  assert.equal(filterHit(compileFilter({ words: ['nitro'], allowed: ['free nitro'], loose: false }), 'free nitro then nitro')?.word, 'nitro')
})

test('a plain hit says how it was written', () => {
  assert.deepEqual(hit(['steam gift*'], 'a STEAM   GIFTS card'), { word: 'steam gift*', text: 'steam   gifts', dressed: false })
})

test('building the largest filter takes no time to speak of, however many * its words have', () => {
  const words = Array.from({ length: FILTER_WORDS_MAX }, (_, i) => `${'il* '.repeat(24)}q${i}`)
  const t0 = performance.now()
  compileFilter({ words, loose: true })
  assert.ok(performance.now() - t0 < 400)
})

test('whichever of a filter\'s words it was, and a word that reads as nothing reads nothing', () => {
  assert.equal(hit(['alpha', 'scam', 'omega'], 'this is sc4m here')?.word, 'scam')
  assert.equal(hit(['scam'], 'this is sc4m here')?.dressed, true)
  assert.equal(hit(['scam'], 'this is scam here')?.dressed, false)
  assert.equal(hit(['­'], 'anything at all'), null)
})
