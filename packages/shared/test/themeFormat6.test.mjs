// Theme format 6 (0.10.0): a theme's own shades of readers' accents (`accents`). What a file may name, what it's refused
// for and in what words, how the install check counts a shade (the file's own color), and what the page lays on for one.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ThemeFileSchema, THEME_FORMAT, THEME_ACCENTS, Accents, ACCENT_TOKENS, themeFormatOf, themeFormatNeeded, themeContrast, themeProperties, themeAccentProperties, lookAsThemeFile, issueWords, baseTokens } from '../dist/index.js'

const parse = (file) => ThemeFileSchema.safeParse(file)
// (a message is a catalog key with its values named: in English, filled in)
const issues = (r) => r.error.issues.map((i) => [issueWords(i), i.path.join('.')])
const DARK_PAPER = baseTokens('dark', 'violet').paper
// A dark theme that leaves the accent to the reader, with a light radial behind the chat
const open = (more = {}) => ({ slandrTheme: 6, name: 'Glass', base: 'dark', tokens: { ink: '236 238 242' }, ...more })
const fixed = (more = {}) => ({ slandrTheme: 6, name: 'Pink', base: 'midnight', tokens: { accent: '255 140 185', 'accent-dark': '255 160 200', 'accent-soft': '54 29 48', 'accent-ink': '255 170 210', 'on-accent': '20 6 10', wordmark: '243 242 247' }, ...more })

test('format 6 is the number; the nine accents are the interface\'s list, and the reader\'s choices are that list', () => {
  assert.equal(THEME_FORMAT, 6)
  assert.deepEqual([...THEME_ACCENTS], ['plum', 'violet', 'iris', 'ocean', 'pine', 'moss', 'ochre', 'amber', 'slate'])
  assert.equal(Accents, THEME_ACCENTS)
  const ok = parse(open({ accents: { violet: { accent: '188 161 255', 'accent-dark': '205 183 255' }, pine: { 'accent-ink': '94 235 200' } } }))
  assert.equal(ok.success, true)
  assert.deepEqual(ok.data.accents.violet, { accent: '188 161 255', 'accent-dark': '205 183 255' })
  // Each of the six may be named
  assert.equal(parse(open({ accents: { slate: Object.fromEntries(ACCENT_TOKENS.map((t) => [t, '1 2 3'])) } })).success, true)
})

test('a shade that isn\'t one is refused, by its path', () => {
  const said = (accents) => { const r = parse(open({ accents })); assert.equal(r.success, false, JSON.stringify(accents)); return issues(r)[0] }
  assert.equal(said({ red: { accent: '1 2 3' } })[1], 'accents')
  assert.equal(said({ violet: { mark: '1 2 3' } })[1], 'accents.violet')
  assert.equal(said({ violet: { paper: '1 2 3' } })[1], 'accents.violet')
  assert.deepEqual(said({ violet: { accent: '#fff' } }), ['A color is "R G B", each 0 to 255', 'accents.violet.accent'])
  assert.deepEqual(said({ violet: { accent: 'url(https://example.com/a.png)' } }), ['A color is "R G B", each 0 to 255', 'accents.violet.accent'])
  assert.deepEqual(said({ violet: {} }), ['A shade names at least one of accent, accent-dark, accent-soft, accent-ink, on-accent or wordmark', 'accents.violet'])
  assert.deepEqual(said({}), ['Accents names at least one of the nine accents', 'accents'])
  assert.equal(said({ violet: { accent: '' } })[1], 'accents.violet.accent')
  assert.equal(said([])[1], 'accents')
})

test('shades need "slandrTheme": 6, and a shade for a token the theme sets is refused by name', () => {
  for (const older of [1, 2, 3, 4, 5]) {
    const r = parse(open({ slandrTheme: older, accents: { violet: { accent: '188 161 255' } } }))
    assert.equal(r.success, false, `says ${older}`)
    assert.ok(issues(r).some(([words, at]) => words === 'Shades of readers’ accents need "slandrTheme": 6' && at === 'accents'), `says ${older}`)
  }
  // The theme sets accent: no reader's violet shows there, so the shade is dead and refused
  const dead = parse(open({ tokens: { ink: '236 238 242', accent: '120 200 255' }, accents: { violet: { accent: '188 161 255', 'accent-ink': '209 188 255' } } }))
  assert.equal(dead.success, false)
  assert.deepEqual(issues(dead), [['The theme sets accent itself, so a reader’s violet never shows there: take it out of the shade, or out of the tokens', 'accents.violet.accent']])
  // …the token it doesn't set may be shaded beside it
  assert.equal(parse(open({ tokens: { ink: '236 238 242', accent: '120 200 255' }, accents: { violet: { 'accent-ink': '209 188 255' } } })).success, true)
  // A theme that fixes all six: every shade is for "Use my accent"
  assert.equal(parse(fixed({ accents: { violet: { accent: '188 161 255' } } })).success, true)
})

test('themeFormatOf says 6 for shades, and what themeFormatNeeded said for everything else', () => {
  const samples = [
    { tokens: { paper: '1 2 3' } },
    { tokens: {}, corners: { card: 4 } },
    { tokens: { 'on-danger': '1 2 3' } },
    { tokens: {}, texture: { chat: [{ tile: 'grain', strength: 20 }] } },
    { tokens: {}, backdrop: { layers: [{ type: 'radial', color: '1 2 3', strength: 20, motion: { type: 'breathe', speed: 30 } }], header: 0 } },
  ]
  for (const s of samples) assert.equal(themeFormatOf(s), themeFormatNeeded(s), JSON.stringify(s))
  assert.equal(themeFormatOf({ tokens: { paper: '1 2 3' }, accents: { violet: { accent: '1 2 3' } } }), 6)
  assert.equal(themeFormatOf({}), 1)
})

// The attack: a server's moderators upload a theme that leaves the accent open and shades every accent to the page's
// own color. A shade is the file's own color, so its pairs refuse, as a theme's own accent on its paper would.
test('a hostile theme shading every accent to its paper is refused, its words naming the accent', () => {
  const everyAccent = Object.fromEntries(Accents.map((a) => [a, { accent: DARK_PAPER }]))
  const variants = {
    'leaves the accent open': open({ accents: everyAccent }),
    'sets accent-ink only': open({ tokens: { ink: '236 238 242', 'accent-ink': '209 188 255' }, accents: everyAccent }),
    'fixes all six (shades under Use my accent)': fixed({ tokens: { ...fixed().tokens, paper: DARK_PAPER }, accents: everyAccent }),
  }
  for (const [name, file] of Object.entries(variants)) {
    const t = ThemeFileSchema.parse(file)
    const lines = themeContrast(t)
    const focus = lines.find((l) => l.id === 'focus')
    assert.ok(focus, name)
    assert.equal(focus.ok, false, name)
    assert.match(focus.text, /^The keyboard’s focus ring is hard to see on the page \(the accent on paper: contrast 1\.00; 3 is the least\)\. That is the theme’s own shade of plum \(accents\.plum\), which readers who pick plum see\.$/, name)
    assert.ok(focus.pairs.some((p) => p.shade === true && p.accent === 'plum' && !p.ok), name)
    assert.ok(lines.some((l) => !l.ok), name)
  }
  // Just one accent shaded so: refused all the same, naming that one
  const one = themeContrast(ThemeFileSchema.parse(open({ accents: { iris: { accent: DARK_PAPER } } })))
  assert.match(one.find((l) => l.id === 'focus' && !l.ok).text, /own shade of iris \(accents\.iris\)/)
  // A switch's words in a shade: refused as the file's own
  const sw = themeContrast(ThemeFileSchema.parse(open({ accents: { ocean: { 'accent-ink': baseTokens('dark', 'ocean')['accent-soft'] } } })))
  assert.match(sw.find((l) => l.id === 'switch' && !l.ok).text, /^The words of a switch’s chosen option are hard to read \(accent-ink on accent-soft: contrast 1\.00; 4\.5 is the least\)\. That is the theme’s own shade of ocean/)
})

test('a shade that passes the ring but is short as a link warns as the file\'s own color does, naming its accent', () => {
  // A strong light wash in the chat window; violet's shade a little lighter than the base's, still short over it
  const wash = { backdrop: { layers: [{ type: 'radial', color: '255 255 255', strength: 30, at: [50, 50], size: 90 }], header: 0 } }
  const t = ThemeFileSchema.parse(open({ ...wash, tokens: { ink: '250 250 250', 'ink-soft': '250 250 250', muted: '250 250 250' }, accents: { violet: { accent: '190 168 240' } } }))
  const lines = themeContrast(t)
  assert.ok(lines.every((l) => l.ok))
  const own = lines.find((l) => l.id === 'backdrop' && l.warning && l.pairs.some((p) => p.shade))
  assert.ok(own, lines.map((l) => l.text).join('\n'))
  assert.equal(own.text, 'Text may be hard to read over this theme’s backdrop: its shade of violet falls to contrast 2.91 where its layers are strongest (4.5 is the least). Lower their strength, or move the text colors further from them.')
  // …and the readers' line, for the accents the file doesn't shade, no longer names violet
  const readers = lines.find((l) => l.id === 'backdrop' && /^With /.test(l.text))
  if (readers) assert.ok(!readers.pairs.some((p) => p.accent === 'violet' && !p.ok && !p.shade))
})

test('a shade that reads takes its accent out of the warning, and an accent without one warns as before', () => {
  // Five accents fall short as links on a darker cream; a darker shade of each passes
  const light = (accents) => ThemeFileSchema.parse({ slandrTheme: accents ? 6 : 5, name: 'Cream', base: 'light', tokens: { paper: '215 205 185', ink: '20 20 20', 'ink-soft': '30 30 30', muted: '40 40 40' }, ...(accents && { accents }) })
  const before = themeContrast(light()).find((l) => l.id === 'backdrop' && l.warning)
  assert.ok(before, 'the accents fall short on cream')
  const short = [...new Set(before.pairs.filter((p) => !p.ok && p.accent).map((p) => p.accent))]
  assert.deepEqual(short, ['ocean', 'pine', 'moss', 'ochre', 'amber'])
  const shades = Object.fromEntries(short.map((a) => [a, { accent: '20 20 20' }]))
  const after = themeContrast(light(shades))
  assert.equal(after.filter((l) => l.warning).length, 0, after.map((l) => l.text).join('\n'))
  assert.ok(after.flatMap((l) => l.pairs).some((p) => p.shade && short.includes(p.accent)))
  // Shading all but one: the warning names that one
  const [kept, ...rest] = short
  if (rest.length) {
    const some = themeContrast(light(Object.fromEntries(rest.map((a) => [a, { accent: '20 20 20' }])))).find((l) => l.warning)
    assert.match(some.text, new RegExp(`the ${kept} accent`))
  }
})

test('a theme without shades measures exactly as before: no pair carries a shade', () => {
  const t = ThemeFileSchema.parse({ slandrTheme: 5, name: 'Plain', base: 'dark', tokens: { paper: '20 24 30', ink: '230 232 236' }, backdrop: { layers: [{ type: 'radial', color: '255 255 255', strength: 12, at: [50, 50], size: 80 }], header: 0 } })
  for (const l of themeContrast(t)) for (const p of l.pairs) assert.equal('shade' in p, false)
  assert.deepEqual(themeAccentProperties(t, 'violet'), {})
  assert.deepEqual(themeAccentProperties(t, 'violet', { readerAccent: true }), {})
})

test('themeAccentProperties: the shade where the reader\'s accent shows, and nothing else', () => {
  const t = ThemeFileSchema.parse(open({ tokens: { ink: '236 238 242', 'accent-ink': '200 200 255' }, accents: { violet: { accent: '188 161 255', 'accent-dark': '205 183 255' }, pine: { 'accent-soft': '22 50 48' } } }))
  assert.deepEqual(themeAccentProperties(t, 'violet'), { '--accent': '188 161 255', '--accent-dark': '205 183 255' })
  assert.deepEqual(themeAccentProperties(t, 'pine'), { '--accent-soft': '22 50 48' })
  assert.deepEqual(themeAccentProperties(t, 'ocean'), {})
  assert.deepEqual(themeAccentProperties(t, null), {})
  assert.deepEqual(themeAccentProperties(t, undefined), {})
  // A theme that fixes all six: the shade only under "Use my accent", where its six are left out
  const f = ThemeFileSchema.parse(fixed({ accents: { violet: { accent: '188 161 255', 'accent-ink': '209 188 255' } } }))
  assert.deepEqual(themeAccentProperties(f, 'violet'), {})
  assert.deepEqual(themeAccentProperties(f, 'violet', { readerAccent: true }), { '--accent': '188 161 255', '--accent-ink': '209 188 255' })
  const page = { ...themeProperties(f, { readerAccent: true }), ...themeAccentProperties(f, 'violet', { readerAccent: true }) }
  assert.equal(page['--accent'], '188 161 255')
  assert.equal(page['--accent-dark'], undefined)
  // themeProperties itself never reads a shade
  assert.deepEqual(themeProperties(f), themeProperties({ ...f, accents: undefined }))
})

test('Save the current look: a theme with shades says 6 and carries them; one without says what it said', () => {
  const t = ThemeFileSchema.parse(open({ accents: { violet: { accent: '188 161 255' } } }))
  const look = { base: 'dark', name: 'Dark', tokens: { ...t.tokens }, theme: t }
  const { file } = lookAsThemeFile(look)
  assert.equal(file.slandrTheme, 6)
  assert.deepEqual(file.accents, t.accents)
  assert.equal(ThemeFileSchema.safeParse(file).success, true)
  const plain = { ...t, slandrTheme: 5, accents: undefined }
  delete plain.accents
  const saved = lookAsThemeFile({ base: 'dark', name: 'Dark', tokens: { ...t.tokens }, theme: plain }).file
  assert.equal(saved.slandrTheme, 1)
  assert.equal('accents' in saved, false)
})

// The backstop for what the interface manifest's rule can't see (scripts/interface/manifest.mjs): a new refinement in a
// release whose format rose may not tighten a field a file of an older format already uses. A file of each format 1 to
// 5, using some of what that format brought, with its name and author at their widest (64), still loads, and says the
// format it needs; so do every pack's files.
test('a file of every older format still loads, name and author at their widest', () => {
  const name = 'N'.repeat(64), author = 'A'.repeat(64)
  const accent6 = { accent: '190 255 60', 'accent-dark': '210 255 120', 'accent-soft': '40 56 8', 'accent-ink': '200 255 100', 'on-accent': '12 20 0', wordmark: '60 220 255' }
  const one = { slandrTheme: 1, name, author, base: 'dark', tokens: { paper: '20 28 22', ink: '230 236 230', ...accent6, 'font-sans': "'Public Sans', system-ui, sans-serif" } }
  const two = {
    ...one, slandrTheme: 2, base: 'midnight',
    corners: { control: 2, card: 3, pill: 3, avatar: 12 },
    backdrop: { layers: [{ type: 'grid', color: '60 220 255', strength: 14, size: 32 }, { type: 'radial', color: '190 255 60', strength: 20, at: [51, 94], size: 60 }], paper: 60 },
    glow: { color: '190 255 60', strength: 60 },
    display: { case: 'upper', tracking: 8, weight: 700 },
    fonts: [{ family: 'Arcade Display', file: 'fonts/display.woff2', weight: '400 700' }],
  }
  const three = { ...two, slandrTheme: 3, backdrop: { layers: [{ type: 'radial', color: '120 220 230', strength: 20, motion: { type: 'breathe', speed: 30 } }, { type: 'grid', color: '60 220 255', strength: 14, size: 32, angle: 45 }], header: 50 } }
  const four = { ...three, slandrTheme: 4, tokens: { ...three.tokens, 'on-danger': '255 255 255' }, depth: 'shadow' }
  const five = {
    ...four, slandrTheme: 5, tokens: { ...four.tokens, 'code-keyword': '255 220 120' },
    backdrop: { layers: [{ type: 'lines', color: '120 170 230', strength: 5, size: 26, margin: { color: '224 90 90', strength: 18, at: 'gutter', weight: 1.5 }, where: 'chat' }, { type: 'grid', color: '60 220 255', strength: 9, size: 32, weight: 2 }], paper: 100, sidebar: 100, panel: 100, header: 100 },
    texture: { columns: [{ tile: 'tooth', blend: 'soft-light', strength: 35, soften: 0.8 }], home: [{ tile: 'tooth', blend: 'soft-light', strength: 60 }] },
    code: { keyword: { weight: 700 }, comment: { italic: true } },
  }
  for (const file of [one, two, three, four, five]) {
    const r = parse(file)
    assert.equal(r.success, true, `format ${file.slandrTheme}: ${r.success || JSON.stringify(issues(r))}`)
    assert.equal(r.data.name, name)
    assert.equal(themeFormatOf(r.data), file.slandrTheme, `the format ${file.slandrTheme} file uses what format ${file.slandrTheme} brought`)
  }
})
