// Theme format 5 (0.9.15): a texture of Slandr's own tiles, a lines layer (and its feed holes), a layer for the chat
// window only and a grid's weight; what each turns into on the page, and the install check's measure of text over a texture.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { ThemeFileSchema, themeFormatNeeded, themeProperties, themeContrast, lookAsThemeFile, backdropCss, feedOnPhone, THEME_PROPERTIES, THEME_TEXTURES, THEME_FORMAT, issueWords } from '../dist/index.js'

const light = (more) => ({ slandrTheme: 5, name: 'Paper', base: 'light', tokens: { paper: '236 224 194', ink: '40 28 16' }, ...more })
const parse = (file) => ThemeFileSchema.safeParse(file)
// (a message is a catalog key with its values named: in English, filled in)
const issues = (r) => r.error.issues.map((i) => [issueWords(i), i.path.join('.')])

test('format 5\'s fields each ask for it by name in an older file (format 6 is the number since 0.10.0)', () => {
  assert.equal(THEME_FORMAT, 6)
  const texture = { chat: [{ tile: 'grain', strength: 25 }] }
  const lines = { layers: [{ type: 'lines', color: '120 170 230', strength: 18, size: 26 }] }
  const chatOnly = { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 20, where: 'chat' }] }
  const weighted = { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 80, weight: 1.5 }] }
  for (const older of [3, 4]) {
    assert.deepEqual(issues(parse(light({ slandrTheme: older, texture }))), [['Texture needs "slandrTheme": 5', 'texture']])
    assert.deepEqual(issues(parse(light({ slandrTheme: older, backdrop: lines }))), [['A lines layer needs "slandrTheme": 5', 'backdrop.layers.0']])
    assert.deepEqual(issues(parse(light({ slandrTheme: older, backdrop: chatOnly }))), [['A layer for the chat window only (where) needs "slandrTheme": 5', 'backdrop.layers.0']])
    assert.deepEqual(issues(parse(light({ slandrTheme: older, backdrop: weighted }))), [['A grid’s weight needs "slandrTheme": 5', 'backdrop.layers.0']])
  }
  for (const more of [{ texture }, { backdrop: lines }, { backdrop: chatOnly }, { backdrop: weighted }]) {
    const r = parse(light(more))
    assert.equal(r.success, true, JSON.stringify(more))
    assert.equal(themeFormatNeeded(r.data), 5)
  }
  // A grid without a weight is what it always was: format 2, its lines 1 px
  const plain = parse(light({ slandrTheme: 2, backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 20 }] } }))
  assert.equal(themeFormatNeeded(plain.data), 2)
  assert.equal(plain.data.backdrop.layers[0].weight, undefined)
  // A file may set nothing but a texture
  assert.equal(parse({ slandrTheme: 5, name: 'Grain', base: 'dark', texture: { home: [{ tile: 'grain-d', blend: 'overlay', strength: 12 }] } }).success, true)
})

test('a texture names only Slandr\'s own tiles, two an area at most, soften on the columns only', () => {
  const r = parse(light({ texture: { columns: [{ tile: 'tooth', strength: 40, soften: 0.8 }] } }))
  assert.deepEqual(r.data.texture.columns, [{ tile: 'tooth', blend: 'soft-light', strength: 40, soften: 0.8 }])
  const odd = parse(light({ texture: { chat: [{ tile: 'https://example.com/noise.png', strength: 20 }] } }))
  assert.equal(odd.success, false)
  assert.match(issueWords(odd.error.issues[0]), /^A tile is one of Slandr's own: grain, grain-d, tooth/)
  assert.equal(parse(light({ texture: { chat: [{ tile: 'ink-chalk', strength: 20 }] } })).success, false, 'the display-type masks are not ground tiles')
  assert.equal(parse(light({ texture: { chat: [{ tile: 'grain', strength: 20, image: 'x' }] } })).success, false, 'nothing but the four fields')
  assert.equal(parse(light({ texture: { chat: [{ tile: 'grain', blend: 'screen', strength: 20 }] } })).success, false)
  assert.equal(parse(light({ texture: { chat: [{ tile: 'grain', strength: 120 }] } })).success, false)
  assert.equal(parse(light({ texture: { chat: [1, 2, 3].map(() => ({ tile: 'grain', strength: 10 })) } })).success, false, 'two an area')
  assert.equal(parse(light({ texture: { sidebar: [{ tile: 'grain', strength: 10 }] } })).success, false, 'chat, columns or home')
  assert.deepEqual(issues(parse(light({ texture: {} }))), [['A texture names at least one place: chat, columns or home', 'texture']])
  for (const area of ['chat', 'home']) {
    assert.deepEqual(issues(parse(light({ texture: { [area]: [{ tile: 'grain', strength: 20, soften: 0.5 }] } }))), [['Soften is for the columns: the chat window, Home and calls keep a texture sharp', `texture.${area}.0.soften`]])
  }
})

test('the tiles the app ships are the ones named, at the sizes and percentiles the check measures', () => {
  const dir = new URL('../../../apps/client/public/textures/', import.meta.url)
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort(), Object.keys(THEME_TEXTURES).sort())
  for (const [name, t] of Object.entries(THEME_TEXTURES)) {
    const { width, height, grey } = greyPng(readFileSync(new URL(`${name}.png`, dir)))
    assert.deepEqual([width, height], [t.size, t.size], name)
    const sorted = Float64Array.from(grey).sort()
    // numpy's percentile: linear between the two nearest ranks
    const at = (q) => { const r = (sorted.length - 1) * q, lo = Math.floor(r); return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (r - lo) }
    assert.deepEqual([Math.round(at(0.01)), Math.round(at(0.99))], [t.low, t.high], name)
  }
})

test('a lines layer, a grid\'s weight and a layer for the chat window, as the page draws them', () => {
  const t = parse(light({ backdrop: { layers: [
    { type: 'lines', color: '120 170 230', strength: 18, size: 26, margin: { color: '224 90 90', strength: 18, at: 56, weight: 1.5 }, where: 'chat' },
    { type: 'grid', color: '206 228 255', strength: 15, size: 80, weight: 1.5 },
    { type: 'lines', color: '170 212 170', strength: 25, size: 88, weight: 44, angle: 90 },
  ] } })).data
  const p = themeProperties(t)
  assert.equal(p['--backdrop'], 'repeating-linear-gradient(0deg, rgb(206 228 255 / 0.15) 0 1.5px, transparent 1.5px 80px), repeating-linear-gradient(90deg, rgb(206 228 255 / 0.15) 0 1.5px, transparent 1.5px 80px), repeating-linear-gradient(90deg, rgb(170 212 170 / 0.25) 0 44px, transparent 44px 88px)')
  assert.equal(p['--backdrop-chat'], `repeating-linear-gradient(180deg, rgb(120 170 230 / 0.18) 0 1px, transparent 1px 26px), ${p['--backdrop']}`, 'the chat window wears every layer, in the file\'s order')
  assert.equal(p['--backdrop-margin'], 'linear-gradient(90deg, transparent 0 56px, rgb(224 90 90 / 0.18) 56px 57.5px, transparent 57.5px)')
  assert.equal(backdropCss(t.backdrop, 'chat'), 'repeating-linear-gradient(180deg, rgb(120 170 230 / 0.18) 0 1px, transparent 1px 26px)')
  // A margin at the message gutter: centred on the line the app keeps between the avatars and the words (index.css)
  const gutter = themeProperties(parse(light({ backdrop: { layers: [{ type: 'lines', color: '120 170 230', strength: 18, size: 26, margin: { color: '224 90 90', strength: 18, at: 'gutter', weight: 1.5 }, where: 'chat' }] } })).data)
  // (a color and a width, which the page lays on the gutter where it knows it: a var() in a property on the root would resolve there, without it)
  assert.deepEqual([gutter['--margin-gutter-color'], gutter['--margin-gutter-weight'], gutter['--backdrop-margin']], ['rgb(224 90 90 / 0.18)', '1.5px', undefined])
  for (const name of ['--margin-gutter-color', '--margin-gutter-weight']) assert.ok(THEME_PROPERTIES.includes(name) && /^--[a-z-]+$/.test(name))
  for (const at of ['left', 'avatars', -4, 401]) assert.equal(parse(light({ backdrop: { layers: [{ type: 'lines', color: '1 2 3', strength: 10, margin: { color: '1 2 3', strength: 10, at } }] } })).success, false, `margin at ${at}`)
  // Every layer for the chat only: the page itself wears none
  const only = themeProperties(parse(light({ backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 20, where: 'chat' }] } })).data)
  assert.equal(only['--backdrop'], 'none')
  for (const name of ['--backdrop-chat', '--backdrop-margin']) assert.ok(THEME_PROPERTIES.includes(name))
  // A theme with none of it draws exactly as before: no new properties
  const before = themeProperties(parse(light({ slandrTheme: 3, backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 20 }] } })).data)
  assert.deepEqual(Object.keys(before).filter((k) => /chat|margin|texture/.test(k)), [])
  assert.equal(before['--backdrop'], 'repeating-linear-gradient(0deg, rgb(1 2 3 / 0.1) 0 1px, transparent 1px 20px), repeating-linear-gradient(90deg, rgb(1 2 3 / 0.1) 0 1px, transparent 1px 20px)')
})

test('a weight under the size, and a layer for the chat window holds still', () => {
  assert.deepEqual(issues(parse(light({ backdrop: { layers: [{ type: 'lines', color: '1 2 3', strength: 10, size: 20, weight: 20 }] } }))), [['A lines layer\'s weight is less than its size, or it is one solid color', 'backdrop.layers.0.weight']])
  assert.deepEqual(issues(parse(light({ backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size: 8, weight: 9 }] } }))), [['A grid\'s weight is less than its size, or it is one solid color', 'backdrop.layers.0.weight']])
  assert.deepEqual(issues(parse(light({ backdrop: { layers: [{ type: 'radial', color: '1 2 3', strength: 10, where: 'chat', motion: { type: 'drift' } }] } }))), [['A layer for the chat window only stays still: it can’t move', 'backdrop.layers.0.motion']])
  assert.equal(parse(light({ backdrop: { layers: [{ type: 'lines', color: '1 2 3', strength: 10, motion: { type: 'drift' } }] } })).success, false, 'a lines layer never moves')
  assert.equal(parse(light({ backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, where: 'home' }] } })).success, false, 'where is "chat" or left out')
  // A scrolling grid's cell is nudged to whole pixels of travel (8.4 to 8): its weight is drawn under that cell, keeping the
  // gap the file wrote, so it never closes into a wash; a 1 px line on a nudged cell stays 1 px
  const grid = (size, weight) => backdropCss(parse(light({ backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 10, size, weight, motion: { type: 'scroll', speed: 60 } }] } })).data.backdrop)
  assert.equal(grid(8.4, 8.3), 'repeating-linear-gradient(0deg, rgb(1 2 3 / 0.1) 0 7.9px, transparent 7.9px 8px), repeating-linear-gradient(90deg, rgb(1 2 3 / 0.1) 0 7.9px, transparent 7.9px 8px)')
  assert.match(grid(24.4, 1), /0 1px, transparent 1px 24px\)/)
  // Beside layers that move, a still lines layer is a still sheet the window's size, and a chat layer stays off the sheets
  const p = themeProperties(parse(light({ backdrop: { layers: [
    { type: 'radial', color: '1 2 3', strength: 10, motion: { type: 'breathe' } },
    { type: 'lines', color: '4 5 6', strength: 10, size: 30 },
    { type: 'grid', color: '7 8 9', strength: 10, size: 20, where: 'chat' },
  ] } })).data)
  assert.deepEqual([p['--backdrop-2'], p['--backdrop-2-inset'], p['--backdrop-2-move'], p['--backdrop-3']], ['repeating-linear-gradient(180deg, rgb(4 5 6 / 0.1) 0 1px, transparent 1px 30px)', '0px', 'none', undefined])
  assert.equal(p['--backdrop-chat'], 'repeating-linear-gradient(0deg, rgb(7 8 9 / 0.1) 0 1px, transparent 1px 20px), repeating-linear-gradient(90deg, rgb(7 8 9 / 0.1) 0 1px, transparent 1px 20px)', 'only its own still layer, where the rest are on sheets')
})

test('a texture on the open grounds is the app\'s own tiles as properties, the first on top; the columns\' are left to the page', () => {
  const t = parse(light({ texture: { chat: [{ tile: 'haze-xl', blend: 'overlay', strength: 26 }, { tile: 'tooth-d', blend: 'overlay', strength: 25 }], home: [{ tile: 'grain', strength: 25 }], columns: [{ tile: 'tooth', strength: 40, soften: 0.8 }] } })).data
  const p = themeProperties(t)
  assert.deepEqual(Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('--texture'))), {
    '--texture-chat-a': 'url("/textures/haze-xl.png")', '--texture-chat-a-size': '1024px', '--texture-chat-a-blend': 'overlay', '--texture-chat-a-strength': '0.26',
    '--texture-chat-b': 'url("/textures/tooth-d.png")', '--texture-chat-b-size': '256px', '--texture-chat-b-blend': 'overlay', '--texture-chat-b-strength': '0.25',
    '--texture-home-a': 'url("/textures/grain.png")', '--texture-home-a-size': '256px', '--texture-home-a-blend': 'soft-light', '--texture-home-a-strength': '0.25',
  })
  for (const k of Object.keys(p).filter((k) => k.startsWith('--texture'))) assert.ok(THEME_PROPERTIES.includes(k), k)
  // The names the page applies before it draws are letters and hyphens only (public/appearance.js)
  assert.ok(Object.keys(p).filter((k) => k.startsWith('--texture')).every((k) => /^--[a-z-]+$/.test(k)))
  // Saving the look keeps it, and says 5
  const { file } = lookAsThemeFile({ base: 'light', name: 'Paper', tokens: t.tokens, theme: t })
  assert.deepEqual([file.slandrTheme, file.texture], [5, t.texture])
})

// The install check (0.9.15): text over a texture, measured as the Stationery Set's texcheck.mjs measures it
const textureLine = (file) => themeContrast(parse(file).data).filter((c) => c.id === 'texture')
const papyrus = { slandrTheme: 5, name: 'Papyrus', base: 'light', tokens: { paper: '236 224 194', sidebar: '240 230 203', panel: '242 233 208', ink: '40 28 16', 'ink-soft': '68 50 30', muted: '92 70 46', 'accent-ink': '16 74 102', pin: '110 68 8', ok: '30 90 46', warn: '110 68 8', accent: '22 94 128', 'accent-dark': '16 74 102', 'accent-soft': '214 226 220', 'on-accent': '255 255 255', wordmark: '40 28 16' } }
const slate = { slandrTheme: 5, name: 'Slate', base: 'midnight', tokens: { paper: '20 42 30', sidebar: '15 33 23', panel: '25 50 37', ink: '242 246 238', 'ink-soft': '218 228 216', muted: '206 222 210', 'accent-ink': '248 226 132', pin: '252 216 166', ok: '178 242 196', warn: '252 216 166', accent: '246 220 112', 'accent-dark': '250 232 150', 'accent-soft': '54 70 38', 'on-accent': '30 40 30', wordmark: '242 246 238' } }

test('the check passes the approved strengths, and is not run without a texture', () => {
  assert.deepEqual(textureLine(papyrus), [])
  const ok = textureLine({ ...papyrus, texture: { chat: [{ tile: 'grain', strength: 25 }], columns: [{ tile: 'grain', strength: 25 }], home: [{ tile: 'grain', strength: 25 }] } })
  assert.deepEqual(ok.map((c) => [c.ok, c.warning, c.text]), [[true, false, 'Text passes contrast over the theme’s texture']])
  // Chalkboard's slate: the grit darkening under the haze lightening as far as the check allows
  const chalk = textureLine({ ...slate, texture: { chat: [{ tile: 'haze-xl', blend: 'overlay', strength: 26 }, { tile: 'tooth-d', blend: 'overlay', strength: 25 }] } })
  assert.deepEqual(chalk.filter((c) => !c.warning).map((c) => c.ok), [true])
})

test('on a dark theme a tile that lightens too far is refused, the tile named; a darkening one is not looked at the same way', () => {
  // Dark's own greys, its muted text the nearest to the ground
  const night = { slandrTheme: 5, name: 'Night', base: 'dark', tokens: { paper: '31 31 31', ink: '220 220 220' } }
  const smear = (strength) => textureLine({ ...night, texture: { chat: [{ tile: 'smear', strength }, { tile: 'grain-d', blend: 'overlay', strength: 30 }] } })[0]
  assert.equal(smear(40).ok, true)
  assert.deepEqual([smear(70).ok, smear(70).text], [false, 'Text is hard to read over the texture in the chat window: the smear tile lightens it until muted text falls to contrast 4.00 (4.5 is the least). Lower its strength, or use a tile that only darkens.'])
  // Its dark half, however strong, moves the ground away from light text
  assert.deepEqual(textureLine({ ...night, texture: { columns: [{ tile: 'grain-d', blend: 'overlay', strength: 100 }] } }).map((c) => c.ok), [true])
  // On a light theme the same measure catches a tile that darkens too far (multiply only darkens)
  const dark = textureLine({ ...papyrus, texture: { home: [{ tile: 'mottle', blend: 'multiply', strength: 80 }] } })
  assert.equal(dark[0].ok, false)
  assert.match(dark[0].text, /^Text is hard to read over the texture on the dashboard and in calls: the mottle tile darkens it until .+ Lower its strength, or use a tile that only lightens\.$/)
})

test('the ground under the chat window has its backdrop on it, and the columns are their own colors', () => {
  // The same texture passes on the plain page and falls short where a strong light layer lies under the chat
  const tex = { chat: [{ tile: 'haze', blend: 'overlay', strength: 40 }] }
  const plainOk = textureLine({ ...slate, texture: tex })[0].ok
  const lit = textureLine({ ...slate, texture: tex, backdrop: { layers: [{ type: 'radial', color: '226 236 228', strength: 40, where: 'chat' }] } })[0]
  assert.deepEqual([plainOk, lit.ok], [true, false])
  // A layer for the chat window doesn't lie under Home
  assert.equal(textureLine({ ...slate, texture: { home: tex.chat }, backdrop: { layers: [{ type: 'radial', color: '226 236 228', strength: 40, where: 'chat' }] } })[0].ok, true)
  // The reader's accent words over a texture, where the file leaves the accent to them, are a warning that installs
  const open = Object.fromEntries(Object.entries(slate.tokens).filter(([name]) => !['accent', 'accent-dark', 'accent-soft', 'accent-ink', 'on-accent', 'wordmark'].includes(name)))
  const chalkLayers = [{ type: 'radial', color: '226 236 228', strength: 8, at: [72, 34], size: 44 }, { type: 'radial', color: '226 236 228', strength: 5, at: [18, 78], size: 56 }, { type: 'linear', color: '226 236 228', strength: 6, angle: 0 }]
  const warned = textureLine({ ...slate, tokens: open, backdrop: { layers: chalkLayers }, texture: { chat: [{ tile: 'haze-xl', blend: 'overlay', strength: 26 }] } })
  assert.ok(warned.every((c) => c.ok))
  assert.match(warned.find((c) => c.warning)?.text ?? '', /^With the .+ accents?, text in the accent is hard to read over the texture in the chat window \(\w+: contrast \d\.\d\d; 4\.5 is the least\)\. People who pick (it|them) will see faint accent words there\.$/)
})

test('a column over a backdrop is see-through: its tiles show their own grey through it, the page under it', () => {
  // The column's tile blends in a group over its color at its solidity (background-blend-mode), so where the color is
  // see-through the tile's raw grey shows: grain at full strength on Dark's columns at 60 lifts them toward the text
  const see = (base, columns, more = {}) => textureLine({ slandrTheme: 5, name: 'Sixty', base, tokens: {}, backdrop: { layers: [{ type: 'linear', color: '0 0 0', strength: 0 }], sidebar: 60, panel: 60, ...more }, texture: { columns } })
  const grain = see('dark', [{ tile: 'grain', strength: 100 }])[0]
  assert.equal(grain.ok, false)
  assert.equal(grain.text, 'Text is hard to read over the texture on the columns: the grain tile lightens it until muted text falls to contrast 1.94 (4.5 is the least). Lower its strength, or make the columns solid (a tile shows its own grey through a see-through column).')
  // Even a tile's dark half lightens a dark column it shows through; the same column made solid takes it
  assert.match(see('dark', [{ tile: 'grain-d', strength: 100 }])[0].text, /^Text is hard to read over the texture on the columns: the grain-d tile lightens it/)
  assert.deepEqual(see('dark', [{ tile: 'grain-d', strength: 100 }], { sidebar: 100, panel: 100 }).map((c) => c.ok), [true])
  assert.equal(see('light', [{ tile: 'grain', strength: 100 }])[0].ok, false)
  // A column color that can't carry the text without any texture is named as that
  const own = textureLine({ slandrTheme: 5, name: 'Grey', base: 'dark', tokens: { sidebar: '70 70 70', muted: '150 150 150' }, texture: { columns: [{ tile: 'grain-d', blend: 'overlay', strength: 10 }] } })[0]
  assert.match(own.text, /^Text is hard to read on the columns: muted text falls to contrast \d\.\d\d over the texture \(4\.5 is the least\), and is short of it on the columns’ own color already\. Pick colors that carry it\.$/)
  // Papyrus as the Stationery Set draws it: columns at 90 with grain, over a backdrop and the page's grain, passes
  const papyrusFive = { ...papyrus, tokens: { ...papyrus.tokens, surface: '248 242 224', line: '212 194 154', edge: '184 160 116' },
    backdrop: { layers: [{ type: 'radial', color: '255 248 226', strength: 45, at: [58, 34], size: 62 }, { type: 'radial', color: '150 104 52', strength: 20, at: [-12, 112], size: 72 }, { type: 'grid', color: '150 110 60', strength: 6, size: 44 }], paper: 85, sidebar: 90, panel: 90, header: 100 },
    texture: { chat: [{ tile: 'grain', strength: 25 }], columns: [{ tile: 'grain', strength: 25 }], home: [{ tile: 'grain', strength: 25 }] } }
  assert.deepEqual(textureLine(papyrusFive).map((c) => [c.ok, c.warning]), [[true, false]])
})

test('the backdrop is measured every way its layers can lie, so a dark layer can\'t hide a light one', () => {
  // Black rising from the bottom over white from the top: stacked, the white is hidden; at the top of the window it stands alone
  const night = (layers, chat = [{ tile: 'grain-d', strength: 10 }]) => textureLine({ slandrTheme: 5, name: 'Night', base: 'dark', tokens: {}, backdrop: { layers }, texture: { chat } })
  const black = { type: 'linear', color: '0 0 0', strength: 100, angle: 0 }, white = { type: 'linear', color: '255 255 255', strength: 60, angle: 180 }
  const both = night([black, white])[0]
  assert.equal(both.ok, false)
  // Nothing a tile does: the backdrop is named
  assert.equal(both.text, 'Text is hard to read over the texture in the chat window: the backdrop under it lightens it until muted text falls to contrast 1.01 (4.5 is the least). Lower the strength of its layers there.')
  assert.equal(night([black])[0].ok, true)
  // A light that rises from far below the window never reaches it at its full strength
  const glow = (at) => night([{ type: 'radial', color: '255 255 255', strength: 60, at, size: 20 }])[0].ok
  assert.deepEqual([glow([50, 50]), glow([50, 150])], [false, true])
})

test('a margin at the gutter: index.css\'s --message-gutter sums the message list\'s own classes', () => {
  // index.css copies the list's layout into --message-gutter (Tailwind classes can't be read there): change one, this fails
  const client = new URL('../../../apps/client/', import.meta.url)
  const read = (path) => readFileSync(new URL(path, client), 'utf8')
  const css = read('src/index.css'), list = read('src/components/chat/MessageList.tsx'), dm = read('src/pages/DirectMessage.tsx')
  /** A spacing class in rem (Tailwind's scale: a step is 0.25rem) */
  const rem = (source, pattern) => { const m = source.match(pattern); assert.ok(m, `${pattern} in the list's classes`); return Number(m[1]) / 4 }
  /** A rule's --message-gutter or --list-pad as rem added up, past the list's own padding (and Compact's 5ch time column) */
  const said = (selector, name = '--message-gutter') => {
    const rule = css.match(new RegExp(`^${selector.replace(/[[\]()*.]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))
    const value = rule?.[1].match(new RegExp(`${name}: ([^;]+);`))?.[1]
    assert.ok(value, `${selector.trim()} sets ${name}`)
    return value.replace(/^calc\(|\)$/g, '').split(' + ').filter((t) => !/^var\(--list-pad\)$|^5ch$/.test(t)).reduce((sum, t) => { assert.match(t, /^[\d.]+rem$/); return sum + Number.parseFloat(t) }, 0)
  }
  // The list's side padding, a channel's and a conversation's
  for (const source of [list, dm]) {
    assert.equal(rem(source, /chat-measure [^"`]*?\bpx-([\d.]+)/), said("[data-ground='chat']", '--list-pad'))
    assert.equal(rem(source, /chat-measure [^"`]*?\bmd:px-([\d.]+)/), said("  [data-ground='chat']", '--list-pad'))
  }
  // Cozy: a row's padding, its avatar's column and half the gap after it
  const cozy = list.match(/className=\{`group relative flex gap-([\d.]+) rounded-xl px-([\d.]+) [\s\S]*?<div className="w-(\d+) shrink-0">/)
  assert.ok(cozy, 'the cozy row and its avatar column')
  assert.equal(said("[data-ground='chat']"), (Number(cozy[2]) + Number(cozy[3]) + Number(cozy[1]) / 2) / 4)
  // Compact: the time's column is 5ch at text-xs, then half its gap, the row's padding before it
  const compact = list.match(/grid grid-cols-\[[^\]]+\] gap-x-([\d.]+) rounded-lg px-([\d.]+) py-0\.5 md:grid-cols-\[[^\]]+\] md:gap-x-([\d.]+) md:px-([\d.]+)[\s\S]*?<(?:time|MessageTime when=\{m\.createdAt\}) className="w-\[5ch\] [^"]*\btext-xs\b/)
  assert.ok(compact, 'the Compact row and its 5ch time column at text-xs')
  assert.equal(said("html[data-density='compact'] [data-ground='chat']"), (Number(compact[2]) + Number(compact[1]) / 2) / 4)
  assert.equal(said("  html[data-density='compact'] [data-ground='chat']"), (Number(compact[4]) + Number(compact[3]) / 2) / 4)
  // A conversation's bubbles: the 32 px avatar's column and half its gap
  const bubble = dm.match(/chat-bubbles group relative flex gap-([\d.]+)[\s\S]*?<span className=\{`w-(\d+) shrink-0/)
  assert.ok(bubble, 'a bubble row and its avatar column')
  for (const selector of ["html [data-ground='chat'][data-bubbles]", "  html [data-ground='chat'][data-bubbles]"]) assert.equal(said(selector), (Number(bubble[2]) + Number(bubble[1]) / 2) / 4)
})

test('feed holes: a lines layer\'s, asked for by name in an older file, inside their bounds', () => {
  const fed = (feed, more) => ({ layers: [{ type: 'lines', color: '170 212 170', strength: 25, size: 88, weight: 44, feed, ...more }] })
  for (const older of [2, 3, 4]) assert.deepEqual(issues(parse(light({ slandrTheme: older, backdrop: fed({}) }))), [['A lines layer with feed holes needs "slandrTheme": 5', 'backdrop.layers.0']])
  const r = parse(light({ backdrop: fed({}) }))
  assert.equal(themeFormatNeeded(r.data), 5)
  // Left out, the canvas's numbers: a 22 px strip, a hole 4 px across its middle every 24 px, a dashed perforation
  assert.deepEqual(r.data.backdrop.layers[0].feed, { width: 22, hole: 4, spacing: 24, perforation: true })
  for (const [feed, why] of [[{ width: 11 }, 'narrow'], [{ width: 29 }, 'wide'], [{ hole: 1 }, 'small hole'], [{ hole: 10.5 }, 'big hole'], [{ spacing: 5 }, 'close'], [{ spacing: 65 }, 'far'],
    [{ perforation: 'wavy' }, 'a style of its own'], [{ perforation: 1 }, 'a number'], [{ color: '1 2 3' }, 'a color of its own'], [{ image: 'holes.png' }, 'an image']]) {
    assert.equal(parse(light({ backdrop: fed(feed) })).success, false, why)
  }
  // A hole and its ring inside the strip, clear of the perforation; holes that don't touch
  assert.deepEqual(issues(parse(light({ backdrop: fed({ width: 12, hole: 5 }) }))), [['A feed hole fits its strip: at most 4 px for a strip 12 px wide', 'backdrop.layers.0.feed.hole']])
  assert.deepEqual(issues(parse(light({ backdrop: fed({ hole: 6, spacing: 15 }) }))), [['Feed holes don\u2019t touch: their spacing is at least 16 px for holes of 6', 'backdrop.layers.0.feed.spacing']])
  for (const perforation of [true, false, 'dashed', 'dotted', 'solid']) assert.equal(parse(light({ backdrop: fed({ perforation }) })).success, true, String(perforation))
  // Wherever its layer is drawn: a layer for the chat window only may carry them too
  assert.equal(parse(light({ backdrop: fed({}, { where: 'chat' }) })).success, true)
})

test('feed holes as the page draws them: numbers, a phone\'s smaller strips, the perforation as a dash', () => {
  const props = (feed, layers = []) => themeProperties(parse(light({ backdrop: { layers: [...layers, { type: 'lines', color: '170 212 170', strength: 25, size: 88, weight: 44, feed }] } })).data)
  const feedOf = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('--feed')))
  assert.deepEqual(feedOf(props({ width: 22, hole: 4, spacing: 24, perforation: 'dashed' })), {
    '--feed-width': '22px', '--feed-hole': '4px', '--feed-spacing': '24px',
    '--feed-width-phone': '12px', '--feed-hole-phone': '3px', '--feed-spacing-phone': '18px',
    '--feed-dash': '3px', '--feed-period': '6px',
  })
  const line = (perforation) => { const p = props({ perforation }); return [p['--feed-dash'], p['--feed-period']] }
  assert.deepEqual([line(true), line('dashed'), line('dotted'), line('solid'), line(false)], [['3px', '6px'], ['3px', '6px'], ['1px', '2px'], ['1px', '1px'], ['0px', '1px']])
  // The first lines layer's feed, should two have one; none without
  const two = props({ width: 16, hole: 3, spacing: 12 }, [{ type: 'lines', color: '1 2 3', strength: 10, feed: { width: 26 } }])
  assert.equal(two['--feed-width'], '26px')
  assert.deepEqual(feedOf(themeProperties(parse(light({ backdrop: { layers: [{ type: 'lines', color: '1 2 3', strength: 10 }] } })).data)), {})
  // Every one is cleared with the theme, and the page's early script takes it (letters and dashes only)
  for (const name of Object.keys(feedOf(props({})))) assert.ok(THEME_PROPERTIES.includes(name) && /^--[a-z-]+$/.test(name), name)
  // A phone's: six elevenths of the strip, three quarters of the hole and the spacing, inside the same rules, at every corner of the bounds
  assert.deepEqual(feedOnPhone({ width: 22, hole: 4, spacing: 24 }), { width: 12, hole: 3, spacing: 18 })
  for (const width of [12, 17, 22, 28]) for (const hole of [1.5, 3, width / 2 - 2]) for (const spacing of [hole * 2 + 4, 24, 64]) {
    const phone = feedOnPhone({ width, hole, spacing })
    assert.ok(phone.width >= 8 && phone.width < width && phone.hole >= 1 && phone.hole <= phone.width / 2 - 2 && phone.spacing >= phone.hole * 2 + 4, JSON.stringify({ width, hole, spacing, phone }))
  }
})

test('feed holes: the left strip fits the room the list leaves before the avatars', () => {
  const repo = new URL('../../../', import.meta.url)
  const css = readFileSync(new URL('apps/client/src/index.css', repo), 'utf8')
  // The list's side padding, a phone's and from 768 px (index.css, which the gutter test above holds to the list's classes)
  const pad = [...css.matchAll(/^ *\[data-ground='chat'\] \{ --list-pad: ([\d.]+)rem;/gm)].map((m) => Number(m[1]) * 16)
  assert.deepEqual(pad, [16, 36])
  // The widest strip a file may ask for (the test above refuses 29)
  const widest = 28
  assert.equal(parse(light({ backdrop: { layers: [{ type: 'lines', color: '1 2 3', strength: 10, feed: { width: widest } }] } })).success, true)
  assert.ok(widest < pad[1] && feedOnPhone({ width: widest, hole: 4, spacing: 24 }).width < pad[0], `a ${widest} px strip in ${pad[1]} px, a phone's in ${pad[0]}`)
})

/** The grey of an 8-bit greyscale PNG, as textures.py writes them (no interlace): enough of the format to read the tiles. */
function greyPng(buf) {
  let at = 8, width = 0, height = 0, kind = 0
  const data = []
  while (at < buf.length) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + len)
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); kind = body[9]; assert.deepEqual([body[8], body[12]], [8, 0], 'an 8-bit tile, not interlaced') }
    if (type === 'IDAT') data.push(body)
    at += 12 + len
  }
  assert.equal(kind, 0, 'greyscale')
  const raw = inflateSync(Buffer.concat(data)), grey = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (width + 1)]
    for (let x = 0; x < width; x++) {
      const v = raw[y * (width + 1) + 1 + x], a = x ? grey[y * width + x - 1] : 0, b = y ? grey[(y - 1) * width + x] : 0, c = x && y ? grey[(y - 1) * width + x - 1] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      grey[y * width + x] = (v + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255
    }
  }
  return { width, height, grey }
}
