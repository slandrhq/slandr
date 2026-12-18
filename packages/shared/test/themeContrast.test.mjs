// What an instance measures when a theme is installed (0.9.13): text on the page, the keyboard's focus
// ring, the words on a destructive button and on Leave, a segmented switch's chosen segment. On the
// file's colors over its base's own. The theme's own colors falling short refuse it; a reader's accent
// falling short on them is a warning, which installs.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ThemeFileSchema, themeContrast, themeContrastRatio, baseTokens, Accents, THEME_BASES } from '../dist/index.js'

const theme = (base, tokens, slandrTheme = 4) => ThemeFileSchema.parse({ slandrTheme, name: 'T', base, tokens })
const lines = (t, id) => themeContrast(t).filter((c) => c.id === id)
const check = (t, id) => lines(t, id)[0]
const installs = (t) => themeContrast(t).every((c) => c.ok)
const six = { accent: '90 160 120', 'accent-dark': '110 180 140', 'accent-soft': '30 50 40', 'accent-ink': '150 220 180', 'on-accent': '7 12 9', wordmark: '90 160 120' }

test('the built-in themes pass every pair, with every accent, and nothing warns', () => {
  for (const base of THEME_BASES) for (const accent of Accents) {
    const checks = themeContrast(theme(base, baseTokens(base, accent), 5))
    assert.deepEqual(checks.map((c) => c.id), ['text', 'focus', 'on-danger', 'leave', 'switch', 'code'], `${base} ${accent}`)
    assert.deepEqual(checks.filter((c) => !c.ok || c.warning).map((c) => c.text), [], `${base} ${accent}`)
  }
})

test('a check is run only when the file sets one of its tokens', () => {
  assert.deepEqual(themeContrast(theme('dark', { 'font-sans': 'Inter, sans-serif' }, 1)), [])
  assert.deepEqual(themeContrast(theme('dark', { pin: '240 200 110' }, 1)), [])
  assert.deepEqual(themeContrast(theme('dark', { danger: '200 60 60' }, 1)).map((c) => c.id), ['on-danger'])
  assert.deepEqual(themeContrast(theme('dark', { leave: '190 70 60' }, 1)).map((c) => c.id), ['leave'])
  assert.deepEqual(themeContrast(theme('dark', { paper: '20 28 22' }, 1)).map((c) => c.id), ['text', 'focus'])
  assert.deepEqual(themeContrast(theme('dark', { accent: '90 160 120' }, 1)).map((c) => c.id), ['focus', 'switch'])
})

test('text: the file\'s ink or paper over the base\'s other', () => {
  // The words as they always were, so a page that shows them (and a suite that reads them) is unchanged.
  assert.equal(check(theme('light', { paper: '200 200 200', ink: '190 190 190' }, 1), 'text').text, 'Text is hard to read on the page (contrast 1.1; 4.5 is the least).')
  assert.equal(check(theme('dark', { paper: '20 28 22', ink: '222 236 242' }, 1), 'text').text, 'Text passes contrast on the page')
  // A ratio just under the least is never printed as the least (4.47 read "contrast 4.5; 4.5 is the least").
  assert.equal(check(theme('light', { ink: '112 112 112' }, 1), 'text').text, 'Text is hard to read on the page (contrast 4.46; 4.5 is the least).')
  // New in 0.9.13: one of the two alone is measured against the base's own (a dark page under Light's dark ink).
  assert.equal(check(theme('light', { paper: '40 40 40' }, 1), 'text').ok, false)
  assert.equal(check(theme('dark', { paper: '40 40 40' }, 1), 'text').ok, true)
})

test('the focus ring, its own accent: the accent at 90 percent on paper and on surface, 3 to 1, and falling short refuses', () => {
  // A theme that fixes a pale accent on a pale page.
  const pale = theme('light', { accent: '200 190 170', 'accent-dark': '180 170 150', 'accent-soft': '240 236 226', 'accent-ink': '90 80 60', 'on-accent': '30 30 30', wordmark: '90 80 60' }, 1)
  const ring = lines(pale, 'focus')
  assert.equal(ring.length, 1, 'a reader\'s accent over it shows on Light\'s own page: no warning')
  assert.deepEqual([ring[0].ok, ring[0].warning], [false, false])
  assert.match(ring[0].text, /^The keyboard’s focus ring is hard to see on the page \(the accent on paper: contrast 1\.\d\d; 3 is the least\)\.$/)
  assert.deepEqual(ring[0].pairs.map((p) => [p.accent, p.ok]), [[null, false], [null, false]])
  assert.equal(installs(pale), false)
  // A file that sets `accent` alone has still set the ring's color: it is its own, and refuses.
  assert.deepEqual(lines(theme('light', { accent: '200 190 170' }, 1), 'focus').map((c) => [c.ok, c.warning]), [[false, false]])
  assert.equal(check(theme('dark', { paper: '20 28 22' }, 1), 'focus').text, 'The keyboard’s focus ring shows on the page and on cards')
  // The ring is the accent at 90 percent over the ground, so a little under the accent's own contrast with it.
  const plum = baseTokens('light', 'plum')
  const measured = check(theme('light', { accent: plum.accent }, 1), 'focus').pairs.find((p) => p.pair === 'the focus ring on paper').ratio
  assert.ok(measured < themeContrastRatio(plum.accent, plum.paper) && measured > 7, String(measured))
})

test('the focus ring, a reader\'s accent: each of the nine is measured, and falling short WARNS without refusing', () => {
  // A theme that leaves the accent to the reader and moves the page under it: no accent of its own to refuse.
  const slab = theme('dark', { paper: '120 120 120', surface: '130 130 130', ink: '0 0 0' }, 1)
  const all = lines(slab, 'focus')
  assert.deepEqual(all.map((c) => [c.ok, c.warning]), [[true, true]])
  assert.match(all[0].text, /^With every built-in accent, the keyboard’s focus ring is weak on this theme’s (page|cards) \(\w+ on (paper|surface): contrast \d\.\d\d; 3 is the least\)\. Everyone will see a faint ring\.$/)
  assert.equal(new Set(all[0].pairs.filter((p) => !p.ok).map((p) => p.accent)).size, 9)
  // A page the base's ink still reads on, with nothing else of the file's falling short: the theme installs, warned.
  const dusk = theme('dark', { paper: '95 95 95', surface: '100 100 100' }, 1)
  // (and code, 0.9.15: the dark base's code colors fall short on its grey cards, so its code shows in one color, warned;
  // and 0.10.0, the dark base's muted and the readers' accents as links fall short on that page, warned)
  assert.deepEqual(themeContrast(dusk).map((c) => [c.id, c.ok, c.warning]), [['text', true, false], ['focus', true, true], ['backdrop', true, true], ['backdrop', true, true], ['code', true, true]])
  assert.equal(installs(dusk), true, 'a warning never refuses')
  // Some of the nine, by name, in the accents' own order.
  const mid = theme('light', { paper: '150 150 150', surface: '160 160 160' }, 1)
  const some = lines(mid, 'focus')
  assert.deepEqual(some.map((c) => [c.ok, c.warning]), [[true, true]])
  const short = Accents.filter((a) => some[0].pairs.some((p) => p.accent === a && !p.ok))
  assert.ok(short.length > 1 && short.length < 9, short.join(' '))
  assert.equal(some[0].text.startsWith(`With the ${short.slice(0, -1).join(', ')} and ${short.at(-1)} accents, the keyboard’s focus ring is weak on this theme’s `), true, some[0].text)
  assert.match(some[0].text, / People who pick them will see a faint ring\.$/)
  // A theme that fixes all six passes with its own accent, and a reader may still put theirs over it: the one line
  // is the warning (a check says one thing unless it refuses), and what fell short in it is the readers' alone.
  const fixed = lines(theme('light', { paper: '150 150 150', surface: '160 160 160', accent: '40 20 30', 'accent-dark': '30 10 20', 'accent-soft': '120 110 115', 'accent-ink': '20 10 15', 'on-accent': '255 255 255', wordmark: '40 20 30' }, 1), 'focus')
  assert.deepEqual(fixed.map((c) => [c.ok, c.warning]), [[true, true]])
  assert.deepEqual([fixed[0].pairs.filter((p) => p.accent === null).every((p) => p.ok), fixed[0].pairs.filter((p) => !p.ok).every((p) => p.accent !== null)], [true, true])
})

test('on-danger on danger, 4.5 to 1: a light red on a dark base needs its own', () => {
  const light = check(theme('dark', { danger: '240 104 96' }, 1), 'on-danger')
  assert.equal(light.ok, false)
  assert.match(light.text, /^The words on a destructive button are hard to read \(on-danger on danger: contrast 3\.\d\d; 4\.5 is the least\)\. Its on-danger is the dark base’s own: set one that this danger carries, in a file that says format 4\.$/)
  assert.equal(check(theme('dark', { danger: '240 104 96', 'on-danger': '20 6 10' }), 'on-danger').text, 'The words on a destructive button pass contrast')
  assert.equal(check(theme('midnight', { danger: '255 92 108' }, 1), 'on-danger').ok, true, 'Midnight\'s own near-black carries a light red')
  assert.match(check(theme('light', { 'on-danger': '160 60 50' }), 'on-danger').text, /4\.5 is the least\)\.$/)
})

test('leave under the words the base draws on it, 4.5 to 1: white on Light and Dark, near-black on Midnight', () => {
  const was = check(theme('dark', { leave: '200 88 82' }, 1), 'leave')
  assert.deepEqual([was.ok, was.warning], [false, false])
  assert.equal(was.text, 'The words on Leave, in a call, are hard to read (the dark base’s white words on leave: contrast 4.22; 4.5 is the least). A file can’t set those words: pick a leave that carries them.')
  assert.equal(check(theme('dark', { leave: '192 84 79' }, 1), 'leave').text, 'The words on Leave, in a call, pass contrast')
  // The same red on Midnight carries Midnight's near-black words; a deep red does not.
  assert.equal(check(theme('midnight', { leave: '200 88 82' }, 1), 'leave').ok, true)
  assert.match(check(theme('midnight', { leave: '120 30 30' }, 1), 'leave').text, /the midnight base’s near-black words on leave: contrast \d\.\d\d; 4\.5 is the least/)
  assert.equal(check(theme('light', { leave: '165 52 42' }, 1), 'leave').ok, true)
})

test('a segmented switch: the chosen segment\'s ring on the track, its words, the other segments\' words', () => {
  assert.deepEqual(lines(theme('dark', six, 1), 'switch').map((c) => c.text), ['A switch shows which option is on, and its words pass contrast'])
  // The track is `selected`: an accent of its own too near it hides the ring, and refuses. (A reader's own accent over it still shows.)
  const near = lines(theme('dark', { ...six, accent: '80 90 85' }, 1), 'switch')
  assert.deepEqual(near.map((c) => [c.ok, c.warning]), [[false, false]])
  assert.match(near[0].text, /^A switch’s chosen option is hard to tell from the others \(accent on selected: contrast 1\.\d\d; 3 is the least\)\.$/)
  assert.deepEqual(near[0].pairs.filter((p) => !p.ok).map((p) => [p.pair, p.accent]), [['accent on selected', null]])
  assert.match(lines(theme('dark', { ...six, 'accent-ink': '60 90 70' }, 1), 'switch')[0].text, /^The words of a switch’s chosen option are hard to read \(accent-ink on accent-soft: contrast \d\.\d\d; 4\.5 is the least\)/)
  // `accent` alone: the ring is the file's (it refuses), the chosen words are still the reader's.
  assert.deepEqual(lines(theme('dark', { accent: '80 90 85' }, 1), 'switch').map((c) => [c.ok, c.warning]), [[false, false]])
  // A track moved under the readers' accents: the words on it are the file's own (they refuse), the ring is each reader's (it warns).
  const moved = lines(theme('dark', { selected: '150 150 150' }, 1), 'switch')
  assert.deepEqual(moved.map((c) => [c.ok, c.warning]), [[false, false], [true, true]])
  assert.match(moved[0].text, /^The words of a switch’s other options are hard to read \(ink on selected: contrast \d\.\d\d; 4\.5 is the least\)\.$/)
  assert.match(moved[1].text, /^With every built-in accent, a switch’s chosen option is hard to tell from the others on this theme \(\w+’s accent on selected: contrast \d\.\d\d; 3 is the least\)\. Everyone will see a weak switch\.$/)
  // A track that keeps the words and loses only some accents' rings: a warning alone, and the theme installs.
  const track = theme('midnight', { selected: '120 60 130' }, 1)
  assert.deepEqual(lines(track, 'switch').map((c) => [c.ok, c.warning]), [[true, true]])
  assert.match(lines(track, 'switch')[0].text, /^With the [a-z, ]+ accents?, a switch’s chosen option /)
  assert.equal(installs(track), true)
})



// The backdrop check (0.10.0, K8 T1): ink, ink-soft, muted and accent (links) over every ground the layers make at one
// point, sampled over the eight window shapes, 4.5 to 1; a warning only, never a refusal
const washed = (base, tokens, layers, more = {}) => ThemeFileSchema.parse({ slandrTheme: 5, name: 'T', base, tokens, backdrop: { layers }, ...more })
const dark3 = { ink: '30 30 30', 'ink-soft': '30 30 30', muted: '30 30 30', paper: '250 250 250' }
const pairOf = (t, name) => lines(t, 'backdrop').flatMap((c) => c.pairs).find((p) => p.pair === name && !p.accent)

test('backdrop: a strong wash warns, names the color and its figure, and the theme installs; a faint one passes', () => {
  assert.ok(themeContrastRatio(dark3.ink, dark3.paper) > 10)
  // Before this check, no line at all; now one warning for the theme's own colors (and one for the readers' accents)
  const strong = washed('light', dark3, [{ type: 'linear', color: '40 40 40', strength: 60 }])
  const said = lines(strong, 'backdrop')
  assert.deepEqual(said.map((c) => [c.ok, c.warning]), [[true, true], [true, true]])
  assert.equal(said[0].text, 'Text may be hard to read over this theme’s backdrop: ink text falls to contrast 3.99 where its layers are strongest (4.5 is the least). Lower their strength, or move the text colors further from them.')
  assert.match(said[1].text, /^With every built-in accent, links are hard to read over this theme’s backdrop \(\w+: contrast \d\.\d\d; 4\.5 is the least\)\. Everyone will see faint accent words there\.$/)
  assert.equal(installs(strong), true)
  // The same at 8: passes, one line
  const faint = washed('light', dark3, [{ type: 'linear', color: '40 40 40', strength: 8 }])
  assert.deepEqual(lines(faint, 'backdrop').map((c) => [c.ok, c.warning, c.text]), [[true, false, 'Text passes contrast over the theme’s backdrop']])
})

test('backdrop: a radial centered outside the window is taken where it reaches, not at its written strength', () => {
  const never = washed('light', dark3, [{ type: 'radial', color: '0 0 0', strength: 100, at: [50, 150], size: 10 }])
  assert.deepEqual(lines(never, 'backdrop').map((c) => c.warning), [false])
  // One that comes in from below the edge: short, and less short than the same black written at its full strength over the window
  const rising = pairOf(washed('light', { ...dark3, ink: '120 120 120', 'ink-soft': '120 120 120', muted: '120 120 120' }, [{ type: 'radial', color: '0 0 0', strength: 100, at: [50, 140], size: 30 }]), 'ink over the backdrop behind the whole window')
  const full = pairOf(washed('light', { ...dark3, ink: '120 120 120', 'ink-soft': '120 120 120', muted: '120 120 120' }, [{ type: 'linear', color: '0 0 0', strength: 100 }]), 'ink over the backdrop behind the whole window')
  assert.ok(rising.ratio > full.ratio * 1.5, `${rising.ratio} ${full.ratio}`)
})

test('backdrop: two washes that can\'t both be strong at one point aren\'t added together; two that share a center are', () => {
  const corners = (a, b) => washed('light', dark3, [{ type: 'radial', color: '0 0 0', strength: 50, at: a, size: 50 }, { type: 'radial', color: '0 0 0', strength: 50, at: b, size: 50 }])
  const apart = pairOf(corners([0, 0], [100, 100]), 'ink over the backdrop behind the whole window').ratio
  const together = pairOf(corners([0, 0], [0, 0]), 'ink over the backdrop behind the whole window').ratio
  const one = pairOf(washed('light', dark3, [{ type: 'radial', color: '0 0 0', strength: 50, at: [0, 0], size: 50 }]), 'ink over the backdrop behind the whole window').ratio
  assert.ok(Math.abs(apart - one) < 0.05, `${apart} ${one}: one corner at a time`)
  assert.ok(together < one - 1, `${together} ${one}: stacked`)
})

test('backdrop: a dark grid over a light wash, the light one alone is measured between the lines', () => {
  const light = { ink: '235 235 235', 'ink-soft': '235 235 235', muted: '235 235 235', paper: '20 20 20' }
  const both = washed('dark', light, [{ type: 'grid', color: '0 0 0', strength: 90, size: 8 }, { type: 'linear', color: '255 255 255', strength: 50 }])
  const alone = washed('dark', light, [{ type: 'linear', color: '255 255 255', strength: 50 }])
  const at = (t) => pairOf(t, 'ink over the backdrop behind the whole window').ratio
  assert.ok(at(both) < 4.5)
  assert.equal(at(both), at(alone))
})

test('backdrop: a wash only some readers\' accents fall short on names those accents', () => {
  const t = washed('light', { muted: '60 60 60', 'ink-soft': '40 40 40' }, [{ type: 'linear', color: '40 0 60', strength: 13 }])
  const said = lines(t, 'backdrop')
  assert.equal(said.length, 1)
  assert.match(said[0].text, /^With the pine, moss and ochre accents, links are hard to read over this theme’s backdrop \(pine: contrast 4\.\d\d; 4\.5 is the least\)\. People who pick them will see faint accent words there\.$/)
  assert.deepEqual([said[0].ok, said[0].warning], [true, true])
})

test('backdrop: under the theme\'s own texture the three inks are left to the texture check, which refuses as before', () => {
  const textured = ThemeFileSchema.parse({ slandrTheme: 5, name: 'T', base: 'light', tokens: { ink: '120 120 120', 'ink-soft': '120 120 120', muted: '120 120 120' }, texture: { chat: [{ tile: 'grain', strength: 20 }], home: [{ tile: 'grain', strength: 20 }] }, backdrop: { layers: [{ type: 'linear', color: '0 0 0', strength: 60 }] } })
  assert.equal(check(textured, 'texture').ok, false)
  assert.match(check(textured, 'texture').text, /the backdrop under it darkens it/)
  assert.ok(lines(textured, 'backdrop').flatMap((c) => c.pairs).every((p) => p.pair.startsWith('accent ')), 'only links')
  // Textured in the chat window only: the other pages' inks are still this check's
  const chatOnly = ThemeFileSchema.parse({ ...textured, texture: { chat: [{ tile: 'grain', strength: 20 }] } })
  assert.ok(lines(chatOnly, 'backdrop').flatMap((c) => c.pairs).some((p) => p.pair === 'muted over the backdrop on the other pages'))
})

test('backdrop: under a texture a grid\'s crossings are still measured for the inks (a faint texture hides nothing)', () => {
  // (K8 read round 1, N1: muted 84 over a black grid at 10 falls to about 4.4 where its lines cross; a 1% texture
  // handed muted to the texture check, whose model lays a grid once, and the warning went)
  const grid = [{ type: 'grid', color: '0 0 0', strength: 10, size: 24, weight: 2 }]
  const tooth = [{ tile: 'tooth-d', blend: 'overlay', strength: 1 }]
  const bare = washed('light', { muted: '84 84 84' }, grid)
  const faint = washed('light', { muted: '84 84 84' }, grid, { texture: { chat: tooth, home: tooth } })
  const mutedShort = (t) => lines(t, 'backdrop').some((c) => c.warning && c.pairs.some((p) => !p.accent && p.pair.startsWith('muted ') && !p.ok))
  assert.equal(mutedShort(bare), true)
  assert.equal(mutedShort(faint), true, 'the texture doesn\'t take the crossings out of the check')
  assert.ok(themeContrast(faint).every((c) => c.ok), 'a warning, never a refusal')
})

test('backdrop: the chat window\'s own layers and margins are measured there, and the other pages without them', () => {
  const t = washed('light', dark3, [{ type: 'lines', color: '0 0 0', strength: 70, size: 24, where: 'chat', margin: { color: '0 0 0', strength: 70, at: 'gutter' } }])
  const said = lines(t, 'backdrop')
  assert.equal(said[0].text, 'Text may be hard to read over this theme’s backdrop in the chat window: ink text falls to contrast 1.07 where its layers are strongest (4.5 is the least). Lower their strength there, or move the text colors further from them.')
  assert.ok(pairOf(t, 'ink over the backdrop on the other pages').ok)
})

test('backdrop: a theme without one is held on its own page, with a line only when ink-soft, muted or links fall short there', () => {
  const faint = theme('light', { muted: '150 150 150' }, 1)
  assert.deepEqual(lines(faint, 'backdrop').map((c) => [c.ok, c.warning, c.text]), [[true, true, 'Some text is hard to read on the page itself: muted text has contrast 2.66 on paper (4.5 is the least). Pick colors that carry it.']])
  assert.equal(installs(faint), true)
  // A reader's accent on a page that takes it poorly
  const grey = lines(theme('light', { paper: '215 215 215', ink: '20 20 20', 'ink-soft': '40 40 40', muted: '60 60 60' }, 1), 'backdrop')
  assert.match(grey[0].text, /^With the [a-z, ]+ accents?, links are hard to read on this theme’s page \(\w+ on paper: contrast \d\.\d\d; 4\.5 is the least\)\. People who pick (it|them) will see faint accent words there\.$/)
  // Passing: no line, so a theme without a backdrop answers as before
  assert.deepEqual(lines(theme('dark', { paper: '20 28 22', ink: '222 236 242' }, 1), 'backdrop'), [])
})

test('backdrop: the heaviest file is measured in a few milliseconds', () => {
  const heavy = ThemeFileSchema.parse({ slandrTheme: 5, name: 'T', base: 'light', tokens: { ...six, accent: '60 90 140' }, backdrop: { layers: [
    { type: 'radial', color: '255 200 160', strength: 60, at: [10, -10], size: 80, motion: { type: 'drift', speed: 40 } },
    { type: 'linear', color: '120 160 255', strength: 30, angle: 135, motion: { type: 'sway', speed: 40 } },
    { type: 'lines', color: '0 0 0', strength: 10, size: 24, margin: { color: '200 60 60', strength: 30, at: 40 } },
  ] } })
  themeContrast(heavy)
  const runs = 20, start = performance.now()
  for (let i = 0; i < runs; i++) themeContrast(heavy)
  const each = (performance.now() - start) / runs
  // Under 5 ms where it was built; the bound leaves room for a slow runner
  assert.ok(each < 25, `${each.toFixed(2)} ms`)
})

test('one half of accent-ink on accent-soft, short with every accent\'s other half, is the file\'s own and refuses (0.9.18, 5d)', () => {
  // A soft as light as the dark base's inks: unreadable under every accent's ink, so it is the file's color, refused, and the refusal says to set both
  const soft = lines(theme('dark', { 'accent-soft': '230 230 230' }, 1), 'switch')
  assert.deepEqual(soft.map((c) => [c.ok, c.warning]), [[false, false]])
  assert.match(soft[0].text, /^The words of a switch’s chosen option are hard to read \(accent-ink on accent-soft: contrast \d\.\d\d; 4\.5 is the least\)\. The file sets accent-soft and not accent-ink, so it meets every accent’s own: set the two together\.$/)
  assert.equal(installs(theme('dark', { 'accent-soft': '230 230 230' }, 1)), false)
  // The other half, the same way
  assert.deepEqual(lines(theme('light', { 'accent-ink': '250 250 250' }, 1), 'switch').map((c) => [c.ok, c.warning]), [[false, false]])
  // Both set and readable: passes, as before
  assert.equal(check(theme('dark', six, 1), 'switch').ok, true)
})

test('a theme with its own whole accent warns only those who also put their accent over it (0.9.18, 5d)', () => {
  const fixed = lines(theme('light', { paper: '150 150 150', surface: '160 160 160', accent: '40 20 30', 'accent-dark': '30 10 20', 'accent-soft': '120 110 115', 'accent-ink': '20 10 15', 'on-accent': '255 255 255', wordmark: '40 20 30' }, 1), 'focus')
  assert.match(fixed[0].text, /(People who pick (it|them) and use it over the theme’s own accent|Anyone who uses their own accent over the theme’s) will see a faint ring\.$/)
  // Without its own accent, still everyone who picks them
  assert.match(lines(theme('light', { paper: '150 150 150', surface: '160 160 160' }, 1), 'focus')[0].text, / People who pick them will see a faint ring\.$/)
})

// A made banner's line of text (0.9.21): read against every colour under it, with a band where the ink alone is under 3 : 1
test('bannerScrim: the line of text gets a band where it would fall under 4.5 : 1, and reads at 4.5 : 1 or better as drawn', async () => {
  const { bannerScrim } = await import('../dist/index.js')
  const blackToWhite = bannerScrim({ kind: 'gradient', colors: ['#000000', '#ffffff'], angle: 90, text: 'x' })
  const ocean = bannerScrim({ kind: 'gradient', colors: ['#1f5f7a'], angle: 90, text: 'x' })
  const stripes = bannerScrim({ kind: 'pattern', colors: ['#ffffff', '#000000'], pattern: 'stripes', text: 'x' })
  const plain = bannerScrim({ kind: 'color', colors: ['#1f5f7a'], text: 'x' })
  // (between 3 and 4.5 : 1 without one: the brand's plum as a gradient, and #2f6f9f)
  const plum = bannerScrim({ kind: 'gradient', colors: ['#7b1b4e'], angle: 90, text: 'x' })
  const blue = bannerScrim({ kind: 'gradient', colors: ['#2f6f9f'], angle: 90, text: 'x' })
  for (const s of [blackToWhite, ocean, stripes, plum, blue]) { assert.ok(s.band, 'a band'); assert.ok(s.textRatio >= 4.5, `${s.textRatio}`) }
  assert.equal(plain.band, null)
  assert.ok(plain.textRatio >= 4.5)
})
