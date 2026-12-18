// "Save the current look as a file": the file is the look that was on.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lookAsThemeFile, themeFormatNeeded, newerThemeFormat, themeProperties, ThemeFileSchema, THEME_FORMAT, THEME_TOKEN_FORMATS, THEME_PROPERTIES, baseTokens, issueWords } from '../dist/index.js'

const tokens = { paper: '6 10 22', accent: '190 255 60', 'font-display': "'Press Start 2P', ui-monospace, monospace", 'font-sans': "'Public Sans', system-ui, sans-serif" }
// A format 2 theme as the account holds it: parsed, so its defaults are filled in.
const arcade = ThemeFileSchema.parse({
  slandrTheme: 2, name: 'Arcade', author: 'Candr', base: 'midnight', tokens,
  corners: { control: 2, card: 3, pill: 3, avatar: 12 },
  backdrop: { layers: [{ type: 'grid', color: '60 220 255', strength: 14, size: 32 }, { type: 'radial', color: '190 255 60', strength: 20, at: [51, 104], size: 60 }], paper: 60 },
  glow: { color: '190 255 60', strength: 60 },
  display: { size: 62, weight: 400 },
})
const look = (theme) => ({ base: 'midnight', name: 'Midnight amber', tokens, theme })

test('a built-in look is its tokens and nothing else', () => {
  const { file, fontsLeft } = lookAsThemeFile(look(null))
  assert.deepEqual(file, { slandrTheme: 1, name: 'Midnight amber', base: 'midnight', tokens })
  assert.deepEqual(fontsLeft, [])
  assert.equal(ThemeFileSchema.safeParse(file).success, true)
})

test('a format 2 theme in use is saved whole', () => {
  const { file, fontsLeft } = lookAsThemeFile(look(arcade))
  assert.equal(file.name, 'Arcade')
  assert.equal(file.author, 'Candr')
  assert.deepEqual(file.corners, { control: 2, card: 3, pill: 3, avatar: 12 })
  assert.deepEqual(file.backdrop, arcade.backdrop)
  assert.deepEqual(file.glow, { color: '190 255 60', strength: 60 })
  assert.deepEqual(file.display, { size: 62, weight: 400 })
  assert.deepEqual(fontsLeft, [])
})

test('…and loads back as the same theme', () => {
  const { file } = lookAsThemeFile(look(arcade))
  const again = ThemeFileSchema.parse(JSON.parse(JSON.stringify(file)))
  // The same but for the number: it used format 3 (0.9.8's additions) under format 2's name, and the saved file says 3.
  assert.deepEqual(again, { ...arcade, slandrTheme: 3 })
  assert.deepEqual(lookAsThemeFile(look(again)).file, file)
})

test('a theme from a package leaves its fonts and the package behind, and says which', () => {
  const packaged = { ...arcade, package: '0b6f6a52-6d1b-4c59-9d0e-1f2f3a4b5c6d', fonts: [
    { family: 'Press Start 2P', file: 'fonts/press-start-2p.woff2', weight: 400, style: 'normal' },
    { family: 'Unused Face', file: 'fonts/unused.woff2', weight: 400, style: 'normal' },
  ] }
  const { file, fontsLeft } = lookAsThemeFile(look(packaged))
  assert.equal('fonts' in file, false)
  assert.equal('package' in file, false)
  assert.deepEqual(fontsLeft, ['Press Start 2P'])
  // What the account's route takes from a file someone loads for themselves: no fonts, no package.
  assert.equal(ThemeFileSchema.safeParse(file).success, true)
  assert.deepEqual(file.corners, arcade.corners)
})

test('a format 1 theme in use stays tokens only', () => {
  const forest = ThemeFileSchema.parse({ slandrTheme: 1, name: 'Forest', base: 'dark', tokens: { paper: '20 28 22' } })
  const { file } = lookAsThemeFile({ base: 'dark', name: 'Dark amber', tokens, theme: forest })
  assert.deepEqual(Object.keys(file).sort(), ['base', 'name', 'slandrTheme', 'tokens'])
  assert.equal(file.name, 'Forest')
})

// Format 3 (0.9.10) is the number for what 0.9.8 added; a saved look says the least format that carries it.
test('a saved look says the least format that carries it', () => {
  const two = (more) => ThemeFileSchema.parse({ slandrTheme: 2, name: 'T', base: 'dark', tokens: { paper: '10 24 36' }, ...more })
  const wash = { type: 'radial', color: '120 220 230', strength: 20 }
  assert.equal(lookAsThemeFile(look(arcade)).file.slandrTheme, 3, 'a light past the edge and display type at 62 percent')
  assert.equal(lookAsThemeFile(look(two({ corners: { control: 2 }, backdrop: { layers: [wash] }, display: { size: 95 } }))).file.slandrTheme, 2)
  for (const [what, more] of [
    ['a layer that moves', { backdrop: { layers: [{ ...wash, motion: { type: 'sway' } }] } }],
    ['a turned grid', { backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 5, angle: 45 }] } }],
    ['a header kept solid', { backdrop: { layers: [wash], header: 100 } }],
    ['a light past the edge', { backdrop: { layers: [{ ...wash, at: [50, -8] }] } }],
    ['small display type', { display: { size: 60 } }],
  ]) assert.equal(themeFormatNeeded(two(more)), 3, what)
  assert.equal(themeFormatNeeded(two({ glow: { color: '1 2 3', strength: 40 } })), 2)
})

test('a file that says 3 loads, and so does one that says 2 and uses format 3 (as 0.9.8 and 0.9.9 wrote them)', () => {
  const moving = { name: 'T', base: 'dark', tokens: { paper: '10 24 36' }, backdrop: { layers: [{ type: 'radial', color: '120 220 230', strength: 20, motion: { type: 'breathe', speed: 30 } }], header: 50 } }
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 3, ...moving }).success, true)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 2, ...moving }).success, true)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 1, ...moving }).success, false)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 4, ...moving }).success, true)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 5, ...moving }).success, true)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 6, ...moving }).success, true)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 7, ...moving }).success, false)
  assert.deepEqual([newerThemeFormat({ slandrTheme: 7 }), newerThemeFormat({ slandrTheme: 6 }), newerThemeFormat({ slandrTheme: 5 }), newerThemeFormat({ slandrTheme: 4 }), newerThemeFormat({ slandrTheme: '9' }), newerThemeFormat(null)], [7, null, null, null, null, null])
})

// Format 4 (0.9.13) is the number for what 0.9.13 added: the on-danger token.
test('a file that sets on-danger says 4, and one that says less is refused by name', () => {
  const red = (slandrTheme, more = {}) => ThemeFileSchema.safeParse({ slandrTheme, name: 'Ember', base: 'dark', tokens: { danger: '240 104 96', 'on-danger': '20 6 10' }, ...more })
  assert.equal(red(4).success, true)
  for (const older of [1, 2, 3]) {
    const refused = red(older)
    assert.equal(refused.success, false, `says ${older}`)
    // (a message is a catalog key with its values named: in English, filled in)
    assert.deepEqual([issueWords(refused.error.issues[0]), refused.error.issues[0].path.join('.')], ['The on-danger token needs "slandrTheme": 4', 'tokens.on-danger'])
  }
  assert.equal(themeFormatNeeded(red(4).data), 4)
  assert.equal(THEME_FORMAT, 6)
  assert.deepEqual(THEME_TOKEN_FORMATS, { 'on-danger': 4, 'code-keyword': 5, 'code-string': 5, 'code-number': 5, 'code-comment': 5, 'code-function': 5, 'code-punctuation': 5 })
  // Everything older still says what it said, and loads: a format 4 Slandr reads 1, 2 and 3 as before.
  assert.equal(themeFormatNeeded(ThemeFileSchema.parse({ slandrTheme: 1, name: 'Forest', base: 'dark', tokens: { paper: '20 28 22', danger: '200 60 60' } })), 1)
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 1, name: 'Square', base: 'light', tokens: {}, corners: { control: 0 } }).error.issues[0].message, 'Corners, a backdrop, a glow, display type and fonts need "slandrTheme": 2 or later')
})

// Format 4 also carries `depth` (0.9.13): how a midnight base draws its depth, a glow of the accent (left out) or a plain shadow.
test('depth: a midnight file that says 4 may set it; one that says less, or sets it on another base, is refused by name', () => {
  const vice = (slandrTheme, more = {}) => ThemeFileSchema.safeParse({ slandrTheme, name: 'Vice', base: 'midnight', tokens: { paper: '26 12 38' }, depth: 'shadow', ...more })
  assert.deepEqual([vice(4).success, vice(4).data.depth, vice(4, { depth: 'glow' }).data.depth], [true, 'shadow', 'glow'])
  assert.equal(themeFormatNeeded(vice(4).data), 4)
  for (const older of [1, 2, 3]) {
    const refused = vice(older)
    assert.equal(refused.success, false, `says ${older}`)
    assert.deepEqual(refused.error.issues.map((i) => [i.message, i.path.join('.')]), [['Depth needs "slandrTheme": 4', 'depth']])
  }
  for (const base of ['light', 'dark']) assert.deepEqual(vice(4, { base }).error.issues.map((i) => [i.message, i.path.join('.')]), [['Depth is for a midnight base: a light or dark one always draws a plain shadow', 'depth']])
  assert.equal(vice(4, { depth: 'neon' }).success, false)
  // A file may set nothing but its depth
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 4, name: 'Plain', base: 'midnight', depth: 'shadow' }).success, true)
  // The page is told by one property, only for a plain shadow, and it is cleared with the rest
  assert.deepEqual([themeProperties(vice(4).data)['--depth-shadow'], '--depth-shadow' in themeProperties(vice(4, { depth: 'glow' }).data), '--depth-shadow' in themeProperties(arcade)], ['1', false, false])
  assert.equal(THEME_PROPERTIES.includes('--depth-shadow'), true)
})

test('a saved look carries the depth of the theme in use, and says 4 for it', () => {
  const plain = ThemeFileSchema.parse({ ...arcade, slandrTheme: 4, depth: 'shadow' })
  const { file } = lookAsThemeFile(look(plain))
  assert.deepEqual([file.depth, file.slandrTheme], ['shadow', 4])
  assert.deepEqual(lookAsThemeFile(look(ThemeFileSchema.parse(file))).file, file)
  // Arcade as it was (no depth): the file has none, and keeps the number it needed
  assert.deepEqual(['depth' in lookAsThemeFile(look(arcade)).file, lookAsThemeFile(look(arcade)).file.slandrTheme], [false, 3])
})

test('a saved look leaves on-danger out when it is the base\'s own, so an ordinary look is not format 4 for nothing', () => {
  // What Appearance reads off the page: every token, on-danger among them.
  const page = (base, more = {}) => ({ ...baseTokens(base, 'plum'), 'font-sans': "'Public Sans', system-ui, sans-serif", ...more })
  for (const base of ['light', 'dark', 'midnight']) {
    const { file } = lookAsThemeFile({ base, name: `${base} plum`, tokens: page(base), theme: null })
    assert.equal(file.slandrTheme, 1, base)
    assert.equal('on-danger' in file.tokens, false, base)
    // (and the six code colors, format 5, the same way)
    assert.equal(Object.keys(file.tokens).some((t) => t.startsWith('code-')), false, base)
    assert.equal(Object.keys(file.tokens).length, Object.keys(page(base)).length - 7, 'every other token is written')
    assert.equal(ThemeFileSchema.safeParse(file).success, true)
  }
  // As a stylesheet may hand it back: spaces around it.
  assert.equal(lookAsThemeFile({ base: 'midnight', name: 'x', tokens: page('midnight', { 'on-danger': ' 20 6  10 ' }), theme: null }).file.slandrTheme, 1)
  // A theme in use that sets its own keeps it, and the file says 4; saved and loaded back it is the same file.
  const abyss = ThemeFileSchema.parse({ slandrTheme: 4, name: 'Abyss', base: 'dark', tokens: { danger: '240 104 96', 'on-danger': '20 6 10' }, corners: { control: 12 } })
  const { file } = lookAsThemeFile({ base: 'dark', name: 'x', tokens: page('dark', abyss.tokens), theme: abyss })
  assert.deepEqual([file.slandrTheme, file.tokens['on-danger'], file.corners], [4, '20 6 10', { control: 12 }])
  assert.deepEqual(lookAsThemeFile({ base: 'dark', name: 'x', tokens: file.tokens, theme: ThemeFileSchema.parse(file) }).file, file)
  // The same token on the base that already gives it: left out again, and the number falls back to what the rest needs.
  const onMidnight = lookAsThemeFile({ base: 'midnight', name: 'x', tokens: page('midnight'), theme: { ...abyss, base: 'midnight', tokens: { 'on-danger': '20 6 10' } } }).file
  assert.deepEqual([onMidnight.slandrTheme, 'on-danger' in onMidnight.tokens], [2, false])
})
