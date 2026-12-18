// Appearance's line for a theme that draws your accent in a shade of its own (format 6, 0.10.0; lib/accentShade.ts):
// lighter or darker by the shade's accent against the accent as Slandr draws it on the theme's base, never by the base,
// and only for a shade that names the accent itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ThemeFileSchema, baseTokens } from '@slandr/shared'
import { accentShade } from '../../src/lib/accentShade.ts'

const theme = (more) => ThemeFileSchema.parse({ slandrTheme: 6, name: 'Glass', base: 'dark', tokens: { ink: '236 238 242' }, ...more })
const darker = (rgb, by = 40) => rgb.split(' ').map((n) => Math.max(0, Number(n) - by)).join(' ')
const lighter = (rgb, by = 40) => rgb.split(' ').map((n) => Math.min(255, Number(n) + by)).join(' ')

test('a dark base with a darker shade says darker; a light base with a lighter one says lighter', () => {
  const violet = baseTokens('dark', 'violet').accent
  assert.equal(accentShade(theme({ accents: { violet: { accent: darker(violet) } } }), 'violet', false), 'darker')
  assert.equal(accentShade(theme({ accents: { violet: { accent: lighter(violet) } } }), 'violet', false), 'lighter')
  const pine = baseTokens('light', 'pine').accent
  assert.equal(accentShade(theme({ base: 'light', tokens: { ink: '20 20 20' }, accents: { pine: { accent: lighter(pine) } } }), 'pine', false), 'lighter')
  assert.equal(accentShade(theme({ base: 'light', tokens: { ink: '20 20 20' }, accents: { pine: { accent: darker(pine) } } }), 'pine', false), 'darker')
  // The same colour as Slandr's says nothing
  assert.equal(accentShade(theme({ accents: { violet: { accent: violet } } }), 'violet', false), null)
})

test('a shade that names only accent-ink or wordmark says nothing; nor does another accent\'s, or none', () => {
  assert.equal(accentShade(theme({ accents: { violet: { 'accent-ink': '205 185 255' } } }), 'violet', false), null)
  assert.equal(accentShade(theme({ accents: { violet: { wordmark: '205 185 255', 'accent-dark': '220 200 255' } } }), 'violet', false), null)
  assert.equal(accentShade(theme({ accents: { pine: { accent: '120 230 190' } } }), 'violet', false), null)
  assert.equal(accentShade(theme({}), 'violet', false), null)
  assert.equal(accentShade(null, 'violet', false), null)
})

test('a theme that fixes its accent says it only with Use my accent', () => {
  const pink = theme({ base: 'midnight', tokens: { accent: '255 140 185', 'accent-dark': '255 160 200', 'accent-soft': '54 29 48', 'accent-ink': '255 170 210', 'on-accent': '20 6 10', wordmark: '243 242 247' }, accents: { violet: { accent: lighter(baseTokens('midnight', 'violet').accent, 20) } } })
  assert.equal(accentShade(pink, 'violet', false), null)
  assert.equal(accentShade(pink, 'violet', true), 'lighter')
})
