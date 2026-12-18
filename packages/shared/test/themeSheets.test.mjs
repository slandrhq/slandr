// A backdrop that moves (0.9.8): what a theme's values turn into on the page.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ThemeFileSchema, themeProperties, THEME_PROPERTIES, lookAsThemeFile } from '../dist/index.js'

const theme = (backdrop) => ThemeFileSchema.parse({ slandrTheme: 2, name: 'T', base: 'dark', tokens: { paper: '10 24 36' }, backdrop })
const still = { layers: [{ type: 'radial', color: '120 220 230', strength: 38, at: [51, -8], size: 30 }, { type: 'grid', color: '1 2 3', strength: 5, size: 32 }] }
const moving = { layers: [
  { type: 'radial', color: '255 120 150', strength: 50, at: [51, 104], size: 36, motion: { type: 'breathe', speed: 40 } },
  { type: 'linear', color: '255 186 140', strength: 70, angle: 180, motion: { type: 'drift' } },
  { type: 'grid', color: '60 220 255', strength: 8, size: 32, motion: { type: 'scroll', speed: 40 } },
] }

test('a still backdrop is the page\'s own background, as before: no sheets', () => {
  const p = themeProperties(theme(still))
  assert.ok(p['--backdrop'].startsWith('radial-gradient(circle at 51% -8%'))
  assert.deepEqual(Object.keys(p).filter((k) => /^--backdrop-\d/.test(k)), [])
  assert.equal('--header-solid' in p, false)
})

test('one moving layer puts every layer on a sheet, the top one first', () => {
  const p = themeProperties(theme({ layers: [still.layers[0], { ...still.layers[1], motion: { type: 'scroll' } }] }))
  assert.equal(p['--backdrop-1-move'], 'none')
  assert.equal(p['--backdrop-2-move'], 'theme-drift 60s linear infinite')
  assert.ok(p['--backdrop'], 'the picture at rest stays, for the page before the app draws')
})

test('a light keeps its place and its reach on the larger sheet', () => {
  const p = themeProperties(theme(moving))
  // 51% across and 104% down the window, on a sheet reaching 20% past each edge: (20 + n) / 1.4
  assert.equal(p['--backdrop-1'], 'radial-gradient(circle calc(hypot(51cqw, 104cqh) * 0.36) at 50.714% 88.571%, rgb(255 120 150 / 0.5), rgb(255 120 150 / 0))')
  assert.equal(p['--backdrop-1-origin'], '50.714% 88.571%')
  assert.equal(p['--backdrop-1-inset'], '-20%')
})

test('a fade keeps the window\'s stretch of its line', () => {
  const p = themeProperties(theme(moving))
  assert.equal(p['--backdrop-2'], 'linear-gradient(180deg, rgb(255 186 140 / 0.7) 14.2857%, rgb(255 186 140 / 0) 85.7143%)')
})

test('each motion: a loop is there and back, a sway starts in the middle, a grid scrolls one cell', () => {
  const p = themeProperties(theme(moving))
  assert.equal(p['--backdrop-1-move'], 'theme-breathe 20s ease-in-out infinite alternate')
  assert.equal(p['--backdrop-1-low'], '0.9')
  assert.equal(p['--backdrop-2-move'], 'theme-drift 30s ease-in-out infinite alternate')
  assert.deepEqual([p['--backdrop-2-x'], p['--backdrop-2-y']], ['0%', '3.571%']) // along its line: straight down
  assert.equal(p['--backdrop-3-move'], 'theme-drift 40s linear infinite')
  assert.deepEqual([p['--backdrop-3-x'], p['--backdrop-3-y'], p['--backdrop-3-inset']], ['0px', '32px', '-32px'])
  const sway = themeProperties(theme({ layers: [{ ...still.layers[0], motion: { type: 'sway', speed: 48 } }] }))
  assert.equal(sway['--backdrop-1-move'], 'theme-sway 24s ease-in-out -12s infinite alternate')
  assert.equal(sway['--backdrop-1-x'], '2.143%')
})

test('a light drifts toward the middle of the window', () => {
  const p = themeProperties(theme({ layers: [{ type: 'radial', color: '1 2 3', strength: 5, at: [0, 50], motion: { type: 'drift' } }, { type: 'radial', color: '1 2 3', strength: 5, at: [50, 100], motion: { type: 'drift' } }] }))
  assert.deepEqual([p['--backdrop-1-x'], p['--backdrop-1-y']], ['3.571%', '0%'])
  assert.deepEqual([p['--backdrop-2-x'], p['--backdrop-2-y']], ['0%', '-3.571%'])
})

test('the channel\'s header: its own solidity, only when a theme sets one', () => {
  assert.equal(themeProperties(theme({ ...still, header: 100 }))['--header-solid'], '1')
  assert.equal(themeProperties(theme({ ...still, header: 40 }))['--header-solid'], '0.4')
})

test('every property a theme can set is one the page knows to clear', () => {
  const p = themeProperties(theme({ ...moving, header: 100 }))
  assert.deepEqual(Object.keys(p).filter((k) => !THEME_PROPERTIES.includes(k)), [])
})

test('saving the look keeps the motion and the header', () => {
  const on = theme({ ...moving, header: 100 })
  const { file } = lookAsThemeFile({ base: 'dark', name: 'x', tokens: on.tokens, theme: on })
  assert.equal(file.backdrop.layers[0].motion.type, 'breathe')
  assert.equal(file.backdrop.header, 100)
  assert.deepEqual(ThemeFileSchema.parse(JSON.parse(JSON.stringify(file))), { ...on, slandrTheme: 3 })
})

test('a grid can be turned: its lines at the angle and a quarter turn on, still or moving', () => {
  const p = themeProperties(theme({ layers: [{ type: 'grid', color: '1 2 3', strength: 7, size: 64, angle: 45 }] }))
  assert.equal(p['--backdrop'], 'repeating-linear-gradient(45deg, rgb(1 2 3 / 0.07) 0 1px, transparent 1px 64px), repeating-linear-gradient(135deg, rgb(1 2 3 / 0.07) 0 1px, transparent 1px 64px)')
  const upright = themeProperties(theme({ layers: [{ type: 'grid', color: '1 2 3', strength: 7, size: 64 }] }))
  assert.ok(upright['--backdrop'].startsWith('repeating-linear-gradient(0deg,'), 'a grid with no angle is drawn as it always was')
})

test('a turned grid scrolls a whole step of its pattern, in whole pixels', () => {
  // On its corners the pattern repeats every diagonal of a cell: 64 x 1.414 = 90.51 px, drawn a hair larger so it's 91.
  const p = themeProperties(theme({ layers: [{ type: 'grid', color: '1 2 3', strength: 7, size: 64, angle: 45, motion: { type: 'scroll', speed: 57 } }] }))
  assert.deepEqual([p['--backdrop-1-x'], p['--backdrop-1-y'], p['--backdrop-1-inset']], ['0px', '91px', '-91px'])
  assert.ok(p['--backdrop-1'].includes('transparent 1px 64.3467px'))
  assert.equal(p['--backdrop'], p['--backdrop-1'], 'the picture at rest has the same cell')
  // Lying a quarter turn over, it is an upright grid again: one cell, straight down.
  const flat = themeProperties(theme({ layers: [{ type: 'grid', color: '1 2 3', strength: 7, size: 40, angle: 90, motion: { type: 'scroll' } }] }))
  assert.deepEqual([flat['--backdrop-1-x'], flat['--backdrop-1-y']], ['0px', '40px'])
  // Between, the nearest step to straight down, along the pattern's own directions: a loop still ends where it began.
  const slight = themeProperties(theme({ layers: [{ type: 'grid', color: '1 2 3', strength: 7, size: 50, angle: 10, motion: { type: 'scroll' } }] }))
  assert.deepEqual([slight['--backdrop-1-x'], slight['--backdrop-1-y']], ['-8.68px', '49.24px'])
})

test('the reader\'s accent over the theme\'s: the six accent tokens are left out, the glow takes the accent, nothing else changes', async () => {
  const { ACCENT_TOKENS, fixesAccent } = await import('../dist/index.js')
  const on = ThemeFileSchema.parse({ slandrTheme: 2, name: 'Arcade', base: 'midnight', tokens: { paper: '6 10 22', accent: '190 255 60', 'accent-dark': '210 255 120', 'accent-soft': '40 56 8', 'accent-ink': '200 255 100', 'on-accent': '12 20 0', wordmark: '60 220 255', 'font-display': "'Press Start 2P', monospace" }, glow: { color: '190 255 60', strength: 60 }, corners: { control: 2 } })
  assert.equal(fixesAccent(on), true)
  const theirs = themeProperties(on), mine = themeProperties(on, { readerAccent: true })
  assert.deepEqual(ACCENT_TOKENS.filter((t) => `--${t}` in mine), [])
  assert.deepEqual(ACCENT_TOKENS.filter((t) => `--${t}` in theirs), [...ACCENT_TOKENS])
  assert.equal(mine['--theme-glow'], '0 0 16px rgb(var(--accent) / 0.48)')
  assert.equal(theirs['--theme-glow'], '0 0 16px rgb(190 255 60 / 0.48)')
  assert.deepEqual([mine['--paper'], mine['--font-display'], mine['--corner-control']], [theirs['--paper'], theirs['--font-display'], theirs['--corner-control']])
  // A theme that leaves the accent to the reader isn't one that fixes it, so the switch has nothing to do.
  assert.equal(fixesAccent(ThemeFileSchema.parse({ slandrTheme: 1, name: 'Forest', base: 'dark', tokens: { paper: '20 28 22', accent: '90 160 120' } })), false)
})
