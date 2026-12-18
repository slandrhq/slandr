// The shared package's words in a language (0.9.20): functions that return words take a translate function `t` and
// say every line as whole messages through it; without one they say English, as before. Zod messages are catalog
// keys whose values (issueValues) whoever shows them fills in.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  inEnglish, issueValues, issueWords, dayWords, dayAhead, lockedBy, builtinBadgeWords, themeContrast, ThemeFileSchema,
  judgeHost, parseBucketAddress, zipInstead, BadgeNameSchema,
} from '../dist/index.js'

/** A language that marks each message, as the pseudo-language does: ⟦English with its values⟧ */
const marked = (key, options) => `⟦${inEnglish(key, options)}⟧`
/** Whole messages only: one, or two side by side (a value that is a phrase of its own is marked inside its message) */
const isWhole = (text) => {
  let depth = 0
  const outside = []
  for (const c of text) {
    if (c === '⟦') depth++
    else if (c === '⟧') depth--
    else if (depth === 0) outside.push(c)
    if (depth < 0) return false
  }
  return depth === 0 && text.startsWith('⟦') && /^ ?$/.test(outside.join(''))
}
const unmark = (text) => text.replace(/⟦|⟧/g, '')

test('English without i18next fills in values and says a count of one in its singular', () => {
  assert.equal(inEnglish('Keep a page under {{max, number}} characters', { max: 100000 }), 'Keep a page under 100,000 characters')
  assert.equal(inEnglish('On {{instance}} for {{count}} years.', { instance: 'Ana’s', count: 1, defaultValue_one: 'On {{instance}} for a year.' }), 'On Ana’s for a year.')
  assert.equal(inEnglish('On {{instance}} for {{count}} years.', { instance: 'Ana’s', count: 3, defaultValue_one: 'On {{instance}} for a year.' }), 'On Ana’s for 3 years.')
  assert.equal(inEnglish('Hello {{name}}'), 'Hello {{name}}')
})

test('a zod message names its values: a limit, a refinement’s params', () => {
  const big = BadgeNameSchema.safeParse('x'.repeat(40)).error.issues[0]
  assert.deepEqual([big.message, issueValues(big).max], ['A name can be up to {{max}} characters', 32])
  assert.equal(issueWords(big), 'A name can be up to 32 characters')
  const feed = ThemeFileSchema.safeParse({ slandrTheme: 5, name: 'F', base: 'light', tokens: {}, backdrop: { layers: [{ type: 'lines', color: '0 0 0', strength: 20, size: 24, feed: { width: 12, hole: 9 } }] } })
  const hole = feed.error.issues.find((i) => i.path.at(-1) === 'hole')
  assert.equal(issueWords(hole), 'A feed hole fits its strip: at most 4 px for a strip 12 px wide')
  assert.equal(issueWords(hole, marked), '⟦A feed hole fits its strip: at most 4 px for a strip 12 px wide⟧')
  // A tile that isn't one of Slandr's names its options; one that isn't a name at all keeps zod's own words
  const tile = (value) => ThemeFileSchema.safeParse({ slandrTheme: 5, name: 'T', base: 'light', tokens: {}, texture: { chat: [{ tile: value, strength: 20 }] } }).error.issues[0]
  assert.match(issueWords(tile('velvet')), /^A tile is one of Slandr's own: grain, /)
  assert.deepEqual([tile(5).code, /^Expected 'grain' \| /.test(tile(5).message), tile(5).message.includes('{{')], ['invalid_type', true, false])
})

test('Today, Yesterday and Tomorrow come through t; a date is Intl’s', () => {
  const now = Date.UTC(2026, 9, 14, 18)
  assert.equal(dayWords(now, now, 'UTC', 'en'), 'Today')
  assert.equal(dayWords(now, now, 'UTC', 'en', marked), '⟦Today⟧')
  assert.equal(dayWords(now - 86_400_000, now, 'UTC', 'en', marked), '⟦Yesterday⟧')
  assert.equal(dayAhead(now + 86_400_000, now, 'UTC', 'en', marked), '⟦Tomorrow⟧')
  assert.equal(dayWords(now - 3 * 86_400_000, now, 'UTC', 'en', marked), 'Sunday, October 11')
})

test('a lock, a built-in badge, a zip and an address say whole messages', () => {
  const lock = { key: 'name', value: {}, reason: null, scope: 'instance', lockedBy: null, updatedAt: '' }
  assert.equal(lockedBy(lock), 'Locked by an instance Admin')
  assert.equal(lockedBy({ ...lock, reason: 'Our name' }, marked), '⟦Locked by an instance Admin: Our name⟧')
  assert.equal(builtinBadgeWords('years', 'Ana’s', 1), 'On Ana’s for a year.')
  assert.equal(builtinBadgeWords('years', 'Ana’s', 4, marked), '⟦On Ana’s for 4 years.⟧')
  assert.equal(zipInstead('pack.rar'), 'pack.rar isn’t a zip, and Slandr takes zip files. Extract it, zip the folder, and upload that.')
  for (const host of ['localhost', '127.0.0.1', '10.0.0.2', '“bad”']) {
    const j = judgeHost(host, false, marked)
    assert.equal(j.ok, false)
    assert.ok(isWhole(j.message), j.message)
    assert.equal(unmark(j.message), judgeHost(host, false).message)
  }
  assert.ok(isWhole(parseBucketAddress('http://s3.example.com', marked).message))
})

test('every contrast line is one or two whole messages, and the same English without t', () => {
  const themes = [
    { base: 'light', tokens: { paper: '200 200 200', ink: '190 190 190' } },
    { base: 'light', tokens: { paper: '150 150 150', surface: '160 160 160' } },
    { base: 'dark', tokens: { accent: '30 30 30', 'accent-soft': '30 50 40', selected: '35 35 35' } },
    { base: 'dark', tokens: { danger: '240 104 96', 'on-danger': '230 100 90' } },
    { base: 'light', tokens: { 'on-danger': '160 60 50' } },
    { base: 'midnight', tokens: { leave: '120 30 30' } },
    { base: 'dark', tokens: { leave: '190 70 60' } },
    { base: 'dark', tokens: { 'accent-soft': '200 220 210' } },
    { base: 'dark', tokens: { 'code-keyword': '40 40 40' } },
    { base: 'light', tokens: { panel: '20 20 20' } },
    { base: 'dark', tokens: { paper: '31 31 31', ink: '220 220 220' }, texture: { chat: [{ tile: 'smear', strength: 70 }, { tile: 'grain-d', blend: 'overlay', strength: 30 }] } },
    { base: 'light', tokens: {}, texture: { home: [{ tile: 'mottle', blend: 'multiply', strength: 80 }] } },
    { base: 'dark', tokens: { sidebar: '60 60 60' }, texture: { columns: [{ tile: 'grain', strength: 100 }, { tile: 'tooth', strength: 100 }] }, backdrop: { layers: [{ type: 'grid', color: '255 255 255', strength: 40, size: 20 }], sidebar: 70 } },
  ]
  let lines = 0
  for (const [i, t] of themes.entries()) {
    const parsed = ThemeFileSchema.safeParse({ slandrTheme: 5, name: `T${i}`, ...t })
    assert.ok(parsed.success, `theme ${i}: ${parsed.error?.issues.map((x) => issueWords(x)).join('; ')}`)
    const english = themeContrast(parsed.data)
    const said = themeContrast(parsed.data, marked)
    assert.equal(said.length, english.length)
    for (const [j, line] of said.entries()) {
      assert.ok(isWhole(line.text), `theme ${i}: ${line.text}`)
      assert.equal(unmark(line.text), english[j].text)
      lines++
    }
  }
  assert.ok(lines > 20, `${lines} lines`)
})
