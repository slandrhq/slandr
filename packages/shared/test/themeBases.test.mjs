// The built-in themes' own values, written a second time in themeBases.ts for the install check and the
// saved look: they are the stylesheet's, and this fails when the two differ.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { THEME_BASE_TOKENS, THEME_ACCENT_TOKENS, THEME_BASE_ON_LEAVE, THEME_TOKENS, THEME_BASES, Accents, baseTokens } from '../dist/index.js'

const css = readFileSync(new URL('../../../apps/client/src/index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The custom properties of the one rule whose selector list is exactly this. */
const rule = (selector) => {
  const at = css.split('}').map((r) => r.split('{')).find(([sel]) => sel.trim().split(/\s*,\s*/).join(', ') === selector)
  assert.ok(at, `no rule for ${selector}`)
  return Object.fromEntries([...at[1].matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const colors = THEME_TOKENS.filter((t) => t.kind === 'color').map((t) => t.name)
const only = (props, names) => Object.fromEntries(Object.entries(props).filter(([name, value]) => names.includes(name) && /^\d+ \d+ \d+$/.test(value)))

test('each base\'s tokens are the stylesheet\'s', () => {
  assert.deepEqual(THEME_BASE_TOKENS.light, only(rule(":root, [data-theme='light']"), colors))
  assert.deepEqual(THEME_BASE_TOKENS.dark, only(rule("[data-theme='dark']"), colors))
  assert.deepEqual(THEME_BASE_TOKENS.midnight, only(rule("[data-theme='midnight']"), colors))
})

test('the words each base draws on leave are the stylesheet\'s --on-leave', () => {
  assert.deepEqual(THEME_BASE_ON_LEAVE, { light: rule(":root, [data-theme='light']")['on-leave'], dark: rule("[data-theme='dark']")['on-leave'], midnight: rule("[data-theme='midnight']")['on-leave'] })
  assert.deepEqual(THEME_BASE_ON_LEAVE, { light: '255 255 255', dark: '255 255 255', midnight: '20 6 10' })
})

test('each accent on each base is the stylesheet\'s', () => {
  for (const accent of Accents) {
    assert.deepEqual(THEME_ACCENT_TOKENS.light[accent], only(rule(accent === 'plum' ? ":root, [data-accent='plum']" : `[data-accent='${accent}']`), colors), `light ${accent}`)
    for (const base of ['dark', 'midnight']) {
      const selector = `[data-theme='${base}'][data-accent='${accent}']${accent === 'plum' ? `, [data-theme='${base}']:not([data-accent])` : ''}`
      assert.deepEqual(THEME_ACCENT_TOKENS[base][accent], only(rule(selector), colors), `${base} ${accent}`)
    }
  }
})

test('a base with an accent has every color token, and nothing else', () => {
  for (const base of THEME_BASES) for (const accent of Accents) assert.deepEqual(Object.keys(baseTokens(base, accent)).sort(), [...colors].sort(), `${base} ${accent}`)
})
